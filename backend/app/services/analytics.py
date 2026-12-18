"""The shop's own statistics: what shoppers look at and search for, on the site and in the app.

The site and the app send small batches of events (POST /api/events): a visit beginning
(`session_start`, with the site's first touch: utm_* and the referring host), a product page
opened, a search with its number of results, a volume put in the cart, a tap on the WhatsApp
button. They are anonymous (a random id the device made for itself), staff are left out, and
nothing leaves the shop's server. Orders are counted from the orders themselves, which keep their
platform and source (never the device id: the events must stay not linked to a person).
«Аналитика» in the admin panel reads `report`.
"""

import re
from datetime import datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from pydantic import ValidationError
from sqlalchemy import and_, case, distinct, func, insert, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import (
    AnalyticsEvent,
    Brand,
    EventKind,
    Order,
    OrderChannel,
    OrderItem,
    OrderReturnItem,
    OrderStatus,
    Product,
)
from app.schemas.analytics import (
    AnalyticsOut,
    ContextStat,
    DayStat,
    EventIn,
    EventsIn,
    PlatformOrders,
    PlatformStat,
    ProductStat,
    SalesBrand,
    SalesChannel,
    SalesOut,
    SalesPayment,
    SalesProduct,
    SearchStat,
    SourceStat,
)

TOP = 20


def normalize_query(text: str | None) -> str | None:
    """A search as people typed it, so «Шанель » and «шанель» count together."""
    if not text:
        return None
    query = re.sub(r"\s+", " ", text).strip().lower()[:100]
    return query or None


KINDS = {k.value for k in EventKind}
# What each kind keeps in `props`.
PROPS = {
    EventKind.session_start: ("source", "medium", "campaign", "referrer"),
    EventKind.whatsapp_click: ("context",),
}


def referrer_host(text: str | None) -> str | None:
    """Only the referring site's host («google.com»), never its path or query."""
    if not text:
        return None
    host = re.sub(r"^[a-z][a-z0-9+.-]*://", "", text.strip().lower()).split("/")[0]
    host = host.split("@")[-1].split(":")[0].removeprefix("www.")
    return host[:100] if re.fullmatch(r"[a-z0-9.-]+", host or "") else None


def _row(e: EventIn, data: EventsIn) -> dict | None:
    kind = EventKind(e.kind)
    query = normalize_query(e.query) if kind == EventKind.search else None
    if kind == EventKind.search and query is None:
        return None
    if kind in (EventKind.view, EventKind.cart) and e.product_id is None:
        return None
    facts = {**e.model_dump(), "referrer": referrer_host(e.referrer)}
    props = {key: facts[key] for key in PROPS.get(kind, ()) if facts[key] is not None}
    return {
        "kind": kind,
        "device": data.device,
        "platform": data.platform,
        "app_version": data.app_version,
        "product_id": e.product_id if kind in (EventKind.view, EventKind.cart) else None,
        "query": query,
        "results": e.results if kind == EventKind.search else None,
        "props": props or None,
    }


def record(db: Session, data: EventsIn, limit: int | None = None) -> int:
    """Store a batch (its first `limit` events). Each event is checked on its own: one that
    doesn't fit, misses what it is about, or is of a kind this server doesn't know yet (an app
    updated over the air before the server) is dropped; the rest are kept. Returns how many."""
    rows = []
    for raw in data.events[:limit]:
        kind = raw.get("kind")
        if not isinstance(kind, str) or kind not in KINDS:
            continue
        try:
            event = EventIn.model_validate(raw)
        except ValidationError:
            continue
        row = _row(event, data)
        if row is not None:
            rows.append(row)
    if rows:
        db.execute(insert(AnalyticsEvent), rows)
        db.commit()
    return len(rows)


def _count(kind: EventKind):
    return func.count().filter(AnalyticsEvent.kind == kind)


def _searches(db: Session, since: datetime, *where) -> list[SearchStat]:
    # What the latest of each search found: the catalog may have changed since the first one.
    latest = func.array_agg(
        aggregate_order_by(AnalyticsEvent.results, AnalyticsEvent.created_at.desc())
    )[1]
    rows = db.execute(
        select(
            AnalyticsEvent.query,
            func.count(),
            func.count(distinct(AnalyticsEvent.device)),
            latest,
        )
        .where(AnalyticsEvent.kind == EventKind.search, AnalyticsEvent.created_at >= since, *where)
        .group_by(AnalyticsEvent.query)
        .order_by(func.count().desc(), AnalyticsEvent.query)
        .limit(TOP)
    ).all()
    return [SearchStat(query=q, searches=n, devices=d, results=r or 0) for q, n, d, r in rows if q]


def report(db: Session, days: int) -> AnalyticsOut:
    # «7 дней»: today and the 6 days before it, in the shop's time zone, as the owner lives them.
    tz = ZoneInfo(get_settings().timezone)
    today = datetime.now(tz).date()
    first = today - timedelta(days=days - 1)
    since = datetime.combine(first, time.min, tzinfo=tz)
    in_period = AnalyticsEvent.created_at >= since

    devices, views, searches, carts, sessions, whatsapp_clicks = db.execute(
        select(
            func.count(distinct(AnalyticsEvent.device)),
            _count(EventKind.view),
            _count(EventKind.search),
            _count(EventKind.cart),
            _count(EventKind.session_start),
            _count(EventKind.whatsapp_click),
        ).where(in_period)
    ).one()

    online = (
        Order.channel == OrderChannel.online,
        Order.status != OrderStatus.cancelled,
        Order.created_at >= since,
    )
    orders_by_platform = [
        PlatformOrders(platform=p, orders=n)
        for p, n in db.execute(
            select(Order.platform, func.count(Order.id))
            .where(*online)
            .group_by(Order.platform)
            .order_by(func.count(Order.id).desc(), Order.platform)
        ).all()
    ]
    orders = sum(p.orders for p in orders_by_platform)

    context = AnalyticsEvent.props["context"].astext
    whatsapp_contexts = [
        ContextStat(context=c, clicks=n)
        for c, n in db.execute(
            select(context, func.count())
            .where(in_period, AnalyticsEvent.kind == EventKind.whatsapp_click)
            .group_by(context)
            .order_by(func.count().desc(), context)
            .limit(TOP)
        ).all()
    ]

    # Where the site's visits came from: the link's utm_source, else the site it came from (as
    # the checkout does for the order's source, lib/analytics.ts orderOrigin). The site only:
    # the app's visits have no link to come by yet.
    source = func.coalesce(
        AnalyticsEvent.props["source"].astext, AnalyticsEvent.props["referrer"].astext
    )
    by_source = dict(
        db.execute(
            select(source, func.count())
            .where(
                in_period,
                AnalyticsEvent.kind == EventKind.session_start,
                AnalyticsEvent.platform == "web",
            )
            .group_by(source)
        ).all()
    )
    source_orders = dict(
        db.execute(
            select(Order.source, func.count(Order.id))
            .where(*online, Order.platform == "web")
            .group_by(Order.source)
        ).all()
    )
    sources = sorted(
        (
            SourceStat(source=key, sessions=by_source.get(key, 0), orders=source_orders.get(key, 0))
            for key in by_source.keys() | source_orders.keys()
        ),
        key=lambda x: (-x.sessions, -x.orders, x.source or ""),
    )[:TOP]

    platforms = [
        PlatformStat(platform=p, devices=n)
        for p, n in db.execute(
            select(AnalyticsEvent.platform, func.count(distinct(AnalyticsEvent.device)))
            .where(in_period)
            .group_by(AnalyticsEvent.platform)
            .order_by(func.count(distinct(AnalyticsEvent.device)).desc())
        ).all()
    ]

    day = func.date(func.timezone(get_settings().timezone, AnalyticsEvent.created_at))
    counted = {
        d: (n, v, s)
        for d, n, v, s in db.execute(
            select(
                day,
                func.count(distinct(AnalyticsEvent.device)),
                _count(EventKind.view),
                _count(EventKind.session_start),
            )
            .where(in_period)
            .group_by(day)
        ).all()
    }
    # Every day of the period, the quiet ones too: the chart shows the whole stretch.
    daily = [
        DayStat(day=d, devices=n, views=v, sessions=s)
        for d in (first + timedelta(days=i) for i in range(days))
        for n, v, s in [counted.get(d, (0, 0, 0))]
    ]

    product_rows = db.execute(
        select(
            AnalyticsEvent.product_id,
            _count(EventKind.view),
            func.count(distinct(AnalyticsEvent.device)).filter(
                AnalyticsEvent.kind == EventKind.view
            ),
            _count(EventKind.cart),
        )
        .where(in_period, AnalyticsEvent.product_id.isnot(None))
        .group_by(AnalyticsEvent.product_id)
        .order_by(_count(EventKind.view).desc(), _count(EventKind.cart).desc())
        .limit(TOP)
    ).all()
    ids = [r[0] for r in product_rows]
    names = {
        pid: (brand, name)
        for pid, brand, name in db.execute(
            select(Product.id, Brand.name, Product.name)
            .join(Brand, Brand.id == Product.brand_id)
            .where(Product.id.in_(ids))
        ).all()
    }
    ordered = dict(
        db.execute(
            select(OrderItem.product_id, func.coalesce(func.sum(OrderItem.quantity), 0))
            .join(Order, Order.id == OrderItem.order_id)
            .where(
                OrderItem.product_id.in_(ids),
                and_(*online),
            )
            .group_by(OrderItem.product_id)
        ).all()
    )
    top_products = [
        ProductStat(
            product_id=pid,
            brand=names[pid][0],
            name=names[pid][1],
            views=v,
            devices=d,
            carts=c,
            ordered=int(ordered.get(pid, 0)),
        )
        for pid, v, d, c in product_rows
        if pid in names  # a product deleted since
    ]

    return AnalyticsOut(
        days=days,
        devices=devices,
        views=views,
        searches=searches,
        carts=carts,
        orders=orders,
        platforms=platforms,
        daily=daily,
        top_products=top_products,
        top_searches=_searches(db, since),
        not_found=_searches(db, since, AnalyticsEvent.results == 0),
        sessions=sessions,
        whatsapp_clicks=whatsapp_clicks,
        whatsapp_contexts=whatsapp_contexts,
        orders_by_platform=orders_by_platform,
        sources=sources,
    )


def _since(days: int) -> datetime:
    tz = ZoneInfo(get_settings().timezone)
    first = datetime.now(tz).date() - timedelta(days=days - 1)
    return datetime.combine(first, time.min, tzinfo=tz)


def sales_report(db: Session, days: int) -> SalesOut:
    """«Продажи»: orders placed in the period (today and the days before it, shop time zone) on
    every channel, not cancelled, net of returns: what was kept, at the price it was sold for."""
    sold = and_(Order.status != OrderStatus.cancelled, Order.created_at >= _since(days))
    returned = (
        select(
            OrderReturnItem.order_item_id.label("item_id"),
            func.sum(OrderReturnItem.quantity).label("qty"),
        )
        .group_by(OrderReturnItem.order_item_id)
        .subquery()
    )
    units = OrderItem.quantity - func.coalesce(returned.c.qty, 0)
    revenue = func.coalesce(func.sum(units * OrderItem.price_applied), 0)
    costed = OrderItem.cost_price.is_not(None)
    profit = func.sum(units * (OrderItem.price_applied - OrderItem.cost_price)).filter(costed)

    def lines(*columns):
        return (
            select(*columns)
            .select_from(OrderItem)
            .join(Order, Order.id == OrderItem.order_id)
            .outerjoin(returned, returned.c.item_id == OrderItem.id)
            .where(sold)
        )

    total, gross_profit, costed_revenue = db.execute(
        lines(
            revenue,
            func.coalesce(profit, 0),
            func.coalesce(func.sum(units * OrderItem.price_applied).filter(costed), 0),
        )
    ).one()
    # An order counts when something of it was kept (a fully returned one is not a sale).
    kept_orders = (
        lines(Order.id).group_by(Order.id).having(func.sum(units) > 0).subquery("kept_orders")
    )
    orders = db.scalar(select(func.count()).select_from(kept_orders)) or 0

    by_product = lines(
        OrderItem.product_id,
        func.max(OrderItem.brand_name),
        func.max(OrderItem.product_name),
        func.coalesce(func.sum(units), 0),
        revenue,
        profit,
    ).group_by(OrderItem.product_id)

    def products(order_by) -> list[SalesProduct]:
        return [
            SalesProduct(product_id=pid, brand=b, name=n, units=u, revenue=r, gross_profit=p)
            for pid, b, n, u, r, p in db.execute(
                by_product.having(func.sum(units) > 0).order_by(order_by).limit(TOP)
            )
        ]

    top_by_revenue = products(revenue.desc())
    top_by_profit = [p for p in products(profit.desc().nulls_last()) if p.gross_profit is not None]

    by_brand = [
        SalesBrand(brand=b, units=u, revenue=r)
        for b, u, r in db.execute(
            lines(OrderItem.brand_name, func.coalesce(func.sum(units), 0), revenue)
            .group_by(OrderItem.brand_name)
            .having(func.sum(units) > 0)
            .order_by(revenue.desc(), OrderItem.brand_name)
            .limit(TOP)
        )
    ]

    # Per order: what was kept of it, then by how it was paid and where it was placed.
    per_order = (
        lines(
            Order.id.label("id"),
            Order.payment_method.label("method"),
            Order.channel.label("channel"),
            Order.platform.label("platform"),
            revenue.label("revenue"),
        )
        .group_by(Order.id)
        .having(func.sum(units) > 0)
        .subquery("per_order")
    )
    by_payment = [
        SalesPayment(method=m, orders=n, revenue=r)
        for m, n, r in db.execute(
            select(per_order.c.method, func.count(), func.sum(per_order.c.revenue))
            .group_by(per_order.c.method)
            .order_by(func.sum(per_order.c.revenue).desc())
        )
    ]
    where = case(
        (per_order.c.channel == OrderChannel.store, "store"),
        (per_order.c.platform.in_(("ios", "android")), "app"),
        else_="site",
    )
    by_channel = [
        SalesChannel(channel=c, orders=n, revenue=r)
        for c, n, r in db.execute(
            select(where, func.count(), func.sum(per_order.c.revenue))
            .group_by(where)
            .order_by(func.sum(per_order.c.revenue).desc())
        )
    ]
    return SalesOut(
        days=days,
        revenue=total,
        orders=orders,
        average_check=(Decimal(total) / orders).quantize(Decimal(1)) if orders else Decimal(0),
        gross_profit=gross_profit,
        costed_revenue=costed_revenue,
        top_by_revenue=top_by_revenue,
        top_by_profit=top_by_profit,
        by_brand=by_brand,
        by_payment=by_payment,
        by_channel=by_channel,
    )
