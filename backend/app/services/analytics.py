"""The shop's own statistics: what shoppers look at and search for, on the site and in the app.

The site and the app send small batches of events (POST /api/events): a product page opened, a
search with its number of results, a volume put in the cart. They are anonymous (a random id the
device made for itself), staff are left out, and nothing leaves the shop's server. Orders are
counted from the orders themselves. «Аналитика» in the admin panel reads `report`.
"""

import re
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, distinct, func, insert, select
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
    OrderStatus,
    Product,
)
from app.schemas.analytics import (
    AnalyticsOut,
    DayStat,
    EventsIn,
    PlatformStat,
    ProductStat,
    SearchStat,
)

TOP = 20


def normalize_query(text: str | None) -> str | None:
    """A search as people typed it, so «Шанель » and «шанель» count together."""
    if not text:
        return None
    query = re.sub(r"\s+", " ", text).strip().lower()[:100]
    return query or None


def record(db: Session, data: EventsIn) -> int:
    """Store a batch; events missing what they are about are dropped. Returns how many."""
    rows = []
    for e in data.events:
        query = normalize_query(e.query) if e.kind == EventKind.search else None
        if e.kind == EventKind.search and query is None:
            continue
        if e.kind != EventKind.search and e.product_id is None:
            continue
        rows.append(
            {
                "kind": e.kind,
                "device": data.device,
                "platform": data.platform,
                "product_id": e.product_id if e.kind != EventKind.search else None,
                "query": query,
                "results": e.results if e.kind == EventKind.search else None,
            }
        )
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

    devices, views, searches, carts = db.execute(
        select(
            func.count(distinct(AnalyticsEvent.device)),
            _count(EventKind.view),
            _count(EventKind.search),
            _count(EventKind.cart),
        ).where(in_period)
    ).one()

    orders = (
        db.scalar(
            select(func.count(Order.id)).where(
                Order.channel == OrderChannel.online,
                Order.status != OrderStatus.cancelled,
                Order.created_at >= since,
            )
        )
        or 0
    )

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
        d: (n, v)
        for d, n, v in db.execute(
            select(day, func.count(distinct(AnalyticsEvent.device)), _count(EventKind.view))
            .where(in_period)
            .group_by(day)
        ).all()
    }
    # Every day of the period, the quiet ones too: the chart shows the whole stretch.
    daily = [
        DayStat(day=d, devices=counted.get(d, (0, 0))[0], views=counted.get(d, (0, 0))[1])
        for d in (first + timedelta(days=i) for i in range(days))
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
                and_(
                    Order.channel == OrderChannel.online,
                    Order.status != OrderStatus.cancelled,
                    Order.created_at >= since,
                ),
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
    )
