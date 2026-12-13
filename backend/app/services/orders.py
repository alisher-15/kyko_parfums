import base64
import hashlib
import hmac
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.config import get_settings
from app.models import (
    Order,
    OrderChannel,
    OrderEvent,
    OrderEventKind,
    OrderItem,
    OrderReturn,
    OrderReturnItem,
    OrderStatus,
    PaymentMethod,
    Product,
    ProductVariant,
    StockReason,
    User,
    UserRole,
)
from app.pricing import Quote, QuoteItem, QuoteLine, build_quote, discount_percent
from app.services import decants
from app.services.promotions import deals_for_variants
from app.services.settings import get_pricing_settings
from app.services.stock import lock_variants, move_stock

# Allowed status transitions. Cancelled and delivered are final.
TRANSITIONS: dict[OrderStatus, set[OrderStatus]] = {
    OrderStatus.new: {OrderStatus.processing, OrderStatus.shipped, OrderStatus.cancelled},
    OrderStatus.processing: {OrderStatus.new, OrderStatus.shipped, OrderStatus.cancelled},
    OrderStatus.shipped: {OrderStatus.processing, OrderStatus.delivered, OrderStatus.cancelled},
    OrderStatus.delivered: set(),
    OrderStatus.cancelled: set(),
}

STATUS_LABELS = {
    OrderStatus.new: "Новый",
    OrderStatus.processing: "В обработке",
    OrderStatus.shipped: "Отправлен",
    OrderStatus.delivered: "Доставлен",
    OrderStatus.cancelled: "Отменён",
}


def load_sellable_variants(
    db: Session, variant_ids: Iterable[int], lock: bool = False
) -> dict[int, ProductVariant]:
    """Active variants of active products (decants only while shown), keyed by id.

    With ``lock=True`` the variant rows are locked (``FOR UPDATE``) in id order so that
    concurrent checkouts cannot oversell stock.
    """
    ids = sorted(set(variant_ids))
    if not ids:
        return {}
    stmt = (
        select(ProductVariant)
        .join(Product, Product.id == ProductVariant.product_id)
        # Decants are sold only while the shop shows them (services/decants.py).
        .where(ProductVariant.id.in_(ids), decants.customer_visible(db), Product.is_active)
        .order_by(ProductVariant.id)
    )
    if lock:
        stmt = stmt.with_for_update(of=ProductVariant)
    return {v.id: v for v in db.scalars(stmt)}


def quote_items(
    db: Session, quantities: dict[int, int], role: UserRole | None, lock: bool = False
) -> tuple[Quote, list[int]]:
    """Price volumes for a buyer of `role` as a checkout does (build_quote over the whole order,
    today's promotions, the pricing settings), and the ids no longer sold. With ``lock`` the
    volumes are locked for the order that takes them."""
    variants = load_sellable_variants(db, quantities, lock=lock)
    deals = deals_for_variants(db, variants.values())
    quote = build_quote(
        [
            QuoteItem(variants[vid], qty, deals.get(vid))
            for vid, qty in quantities.items()
            if vid in variants
        ],
        role,
        get_pricing_settings(db),
    )
    return quote, [vid for vid in quantities if vid not in variants]


def line_item(line: QuoteLine, original_quantity: int, backordered: int) -> OrderItem:
    """An order line from a priced quote line, with the snapshot of what was bought."""
    v = line.variant
    return OrderItem(
        variant_id=v.id,
        quantity=line.quantity,
        original_quantity=original_quantity,
        backordered=backordered,
        list_price=line.list_price,
        discount_percent=discount_percent(line.list_price, line.unit_price),
        price_applied=line.unit_price,
        promotion_id=line.deal.promotion_id if line.deal else None,
        promotion_title=line.deal.title if line.deal else None,
        price_tier=line.tier,
        brand_name=v.product.brand.name,
        product_name=v.product.name,
        product_id=v.product_id,
        volume_ml=v.volume_ml,
        option=v.option,
        is_tester=v.is_tester,
        is_decant=v.is_decant,
        cost_price=v.cost_price,
    )


def take_lines(db: Session, order: Order, quote: Quote, user: User | None) -> None:
    """The quote's lines into a new order, their stock taken as a checkout takes it: what the
    shop doesn't have goes into a backorder (ordered from a supplier; the manager confirms the
    date). The volumes are locked by the caller (``quote_items(lock=True)``)."""
    for line in quote.lines:
        backordered = max(0, line.quantity - max(line.variant.stock, 0))
        move_stock(
            db,
            line.variant,
            -line.quantity,
            StockReason.online_order,
            order=order,
            user=user,
            allow_backorder=True,
        )
        order.items.append(line_item(line, line.quantity, backordered))


def order_load_options():
    """Eager-load everything an order page shows (items, returns, history).

    Use with ``.execution_options(populate_existing=True)`` after a commit in the same session,
    so rows created in this request get their database defaults (ids, timestamps).
    """
    return (
        selectinload(Order.items).selectinload(OrderItem.return_items),
        selectinload(Order.returns)
        .selectinload(OrderReturn.items)
        .joinedload(OrderReturnItem.order_item),
        selectinload(Order.events),
        joinedload(Order.user),
        joinedload(Order.created_by),
        joinedload(Order.paid_by),
    )


def guest_key(order_id: int) -> str:
    """The secret of a guest's link to their order: only the shop can make it (jwt_secret)."""
    mac = hmac.new(
        get_settings().jwt_secret.encode(), f"guest-order:{order_id}".encode(), hashlib.sha256
    )
    return base64.urlsafe_b64encode(mac.digest()[:18]).decode()


def guest_key_is_good(order_id: int, key: str) -> bool:
    return hmac.compare_digest(guest_key(order_id), key or "")


def customer_link(order: Order) -> str:
    """Where the customer sees the order: the account, or a guest's own link."""
    base = get_settings().frontend_url.rstrip("/")
    if order.user_id is None:
        return f"{base}/orders/{order.id}?key={guest_key(order.id)}"
    return f"{base}/account/orders/{order.id}"


def add_event(order: Order, kind: OrderEventKind, message: str, user: User | None = None) -> None:
    order.events.append(OrderEvent(kind=kind, message=message, user_id=user.id if user else None))


def fmt_money(amount: Decimal) -> str:
    whole = f"{amount:,.2f}".replace(",", " ").removesuffix(".00")
    return f"{whole} {get_settings().currency_sign}"


def allowed_transitions(order: Order) -> set[OrderStatus]:
    return set(TRANSITIONS[order.status])


def change_status(
    db: Session, order: Order, new_status: OrderStatus, user: User | None = None
) -> None:
    if new_status == order.status:
        return
    if new_status not in allowed_transitions(order):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Нельзя сменить статус «{STATUS_LABELS[order.status]}» "
            f"на «{STATUS_LABELS[new_status]}»",
        )
    if new_status == OrderStatus.cancelled and order.paid_at is not None:
        # The money is in the drawer (or the bank): «Итоги смены» would keep it as received.
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Заказ оплачен: верните деньги покупателю, и владелец снимет отметку об оплате — "
            "тогда заказ можно отменить",
        )
    if new_status == OrderStatus.cancelled:
        restock(db, order, user)
    add_event(
        order,
        OrderEventKind.status,
        f"Статус: {STATUS_LABELS[order.status]} → {STATUS_LABELS[new_status]}",
        user,
    )
    order.status = new_status


def restock(db: Session, order: Order, user: User | None = None) -> None:
    variants = lock_variants(db, (i.variant_id for i in order.items))
    for item in order.items:
        v = variants.get(item.variant_id)
        if v is not None:
            move_stock(db, v, item.quantity, StockReason.order_cancel, order=order, user=user)


EDITABLE = {OrderStatus.new, OrderStatus.processing}
# Why a paid order's lines don't change (the clients show it as it is).
PAID_ORDER_LOCKED = (
    "Заказ оплачен: состав не меняется. Сначала владелец снимает отметку об оплате — "
    "тогда состав можно изменить"
)


def edit_items(
    db: Session,
    order: Order,
    quantities: dict[int, int],
    reason: str | None,
    user: User,
    add: dict[int, int] | None = None,
) -> None:
    """Change what an order that hasn't been shipped yet holds.

    A line's quantity goes down (0 removes it; freed stock goes back, missing units first) or up
    (the extra units are taken like an online checkout's, into a backorder when the shop lacks
    them; the line keeps its price). Volumes in `add` ({variant_id: quantity}) become new lines,
    priced as the order's buyer would be priced now (the role at checkout, today's promotions,
    the tier rules of build_quote over the whole order) and snapshotted like checkout's lines.
    """
    add = dict(add or {})
    if order.status not in EDITABLE:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Состав можно менять только у нового заказа или в обработке"
        )
    if order.paid_at is not None:
        # The payment holds the order's sum then (paid_amount, «Итоги смены»): a new total would
        # leave the shift and the order disagreeing, as a cancel would.
        raise HTTPException(status.HTTP_409_CONFLICT, PAID_ORDER_LOCKED)
    by_id = {i.id: i for i in order.items}
    unknown = set(quantities) - set(by_id)
    if unknown:
        raise HTTPException(422, "Позиция не относится к этому заказу")
    for item_id, qty in quantities.items():
        if qty < 0:
            raise HTTPException(422, f"{by_id[item_id].label}: количество не может быть меньше 0")
    final = {i.id: quantities.get(i.id, i.quantity) for i in order.items}

    # One line per volume, as at checkout. An added volume that a kept line already holds is a
    # quantity change of that line, so it is refused here (the panels raise the line instead).
    def kept_line(variant_id: int, other_than: int | None = None) -> OrderItem | None:
        return next(
            (
                i
                for i in order.items
                if i.variant_id == variant_id and i.id != other_than and final[i.id] > 0
            ),
            None,
        )

    for variant_id in add:
        line = kept_line(variant_id)
        if line is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{line.label}: этот товар уже есть в заказе — измените количество в его строке",
            )
    # A volume added back after it was taken out (now or in an earlier edit) brings back its
    # own line, with the price the buyer had at checkout: a raise of that line, not a new one.
    for variant_id in list(add):
        removed = sorted(
            (i for i in order.items if i.variant_id == variant_id and final[i.id] == 0),
            key=lambda i: (i.original_quantity == 0, i.id),
        )
        if removed:
            final[removed[0].id] = add.pop(variant_id)
    if all(q == 0 for q in final.values()) and not add:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Нельзя убрать все позиции — отмените заказ целиком"
        )
    changed = [i for i in order.items if final[i.id] != i.quantity]
    if not changed and not add:
        return
    grown = [i for i in changed if final[i.id] > i.quantity]
    for item in grown:
        if item.variant_id is None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{item.label}: товара больше нет в каталоге — количество можно только уменьшить",
            )
        if kept_line(item.variant_id, other_than=item.id) is not None:
            # A removed line raised again while another line of its volume is in the order.
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{item.label}: этот товар уже есть в заказе другой строкой — "
                "измените количество в ней",
            )

    # One lock for every volume touched, in id order (no deadlocks with checkouts).
    variants = lock_variants(
        db, [i.variant_id for i in changed] + list(add) + [i.variant_id for i in order.items]
    )
    # What may be taken (more units, new lines) is what a checkout could sell now.
    sellable = load_sellable_variants(db, [i.variant_id for i in grown] + list(add))
    for item in grown:
        if item.variant_id not in sellable:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{item.label}: товар сейчас не продаётся — количество можно только уменьшить",
            )
    missing = [vid for vid in add if vid not in sellable]
    if missing:
        names = ", ".join(variants[vid].label if vid in variants else f"№{vid}" for vid in missing)
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            {"message": f"Больше не продаются: {names}", "variant_ids": missing},
        )

    parts = []
    for item in changed:
        new_qty = final[item.id]
        delta = new_qty - item.quantity
        v = variants.get(item.variant_id)
        if delta < 0:
            if v is not None:
                move_stock(
                    db, v, -delta, StockReason.order_edit, order=order, user=user, note=reason
                )
            # The units taken off are the missing ones first: they no longer have to be bought.
            item.backordered = max(0, item.backordered + delta)
        else:
            # More units, as a checkout takes them: the missing ones are owed (a backorder).
            item.backordered += max(0, delta - max(v.stock, 0))
            move_stock(
                db,
                v,
                -delta,
                StockReason.order_edit,
                order=order,
                user=user,
                note=reason,
                allow_backorder=True,
            )
        parts.append(
            f"{item.label} — убрано"
            if new_qty == 0
            else f"{item.label}: {item.quantity} → {new_qty}"
        )
        item.quantity = new_qty

    if add:
        parts += _add_lines(db, order, add, variants, user, reason)
    order.total_amount = sum((i.price_applied * i.quantity for i in order.items), Decimal(0))
    message = (
        "Менеджер изменил состав: "
        + "; ".join(parts)
        + f". Новая сумма: {fmt_money(order.total_amount)}"
    )
    if reason:
        message += f". Причина: {reason}"
    add_event(order, OrderEventKind.edited, message, user)


def _add_lines(
    db: Session,
    order: Order,
    add: dict[int, int],
    variants: dict[int, ProductVariant],
    user: User,
    reason: str | None,
) -> list[str]:
    """New lines priced like a checkout of the whole order by its buyer now; their history."""
    current = [
        (variants[i.variant_id], i.quantity)
        for i in order.items
        if i.quantity > 0 and i.variant_id in variants
    ]
    new = [(variants[vid], qty) for vid, qty in add.items()]
    deals = deals_for_variants(db, [v for v, _ in current + new])
    quote = build_quote(
        [QuoteItem(v, q, deals.get(v.id)) for v, q in current + new],
        order.customer_role,
        get_pricing_settings(db),
    )
    priced = {line.variant.id: line for line in quote.lines[len(current) :]}
    parts = []
    for vid in add:
        line = priced[vid]
        v = line.variant
        backordered = max(0, line.quantity - max(v.stock, 0))
        move_stock(
            db,
            v,
            -line.quantity,
            StockReason.order_edit,
            order=order,
            user=user,
            note=reason,
            allow_backorder=True,
        )
        # Not in the order at checkout: «было 0».
        item = line_item(line, original_quantity=0, backordered=backordered)
        order.items.append(item)
        parts.append(f"добавлено: {item.label} × {line.quantity} по {fmt_money(line.unit_price)}")
    return parts


CONTACT_FIELDS = {
    "contact_name": "имя",
    "contact_phone": "телефон",
    "delivery_city": "город",
    "delivery_address": "адрес доставки",
}


def edit_contacts(order: Order, changes: dict, user: User) -> None:
    """The buyer's name, phone and delivery address as the manager fixed them (None = as is).

    A cancelled order is final; the address only matters until the parcel leaves.
    """
    fields = {
        k: v.strip()
        for k, v in changes.items()
        if k in CONTACT_FIELDS and v is not None and v.strip() != (getattr(order, k) or "").strip()
    }
    if not fields:
        return
    if order.status == OrderStatus.cancelled:
        raise HTTPException(status.HTTP_409_CONFLICT, "Заказ отменён — данные уже не меняются")
    late = {"delivery_city", "delivery_address"} & set(fields)
    if late and order.status in (OrderStatus.shipped, OrderStatus.delivered):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Заказ уже отправлен — адрес доставки не поменять"
        )
    parts = []
    for k, v in fields.items():
        setattr(order, k, v)
        parts.append(f"{CONTACT_FIELDS[k]}: {v}")
    add_event(order, OrderEventKind.edited, "Менеджер изменил данные: " + "; ".join(parts), user)


@dataclass
class ReturnLine:
    order_item_id: int
    quantity: int
    restock: bool = True


def returned_before(db: Session, request_key: str | None, order: Order, user: User) -> bool:
    """Whether a retried «Оформить возврат» (same key) already recorded its return.

    The key belongs to the one press that made it: on another order, or sent by another staff
    member, it is refused rather than taken for theirs."""
    if not request_key:
        return False
    found = db.execute(
        select(OrderReturn.order_id, OrderReturn.created_by_id).where(
            OrderReturn.request_key == request_key
        )
    ).first()
    if found is None:
        return False
    if found.order_id != order.id or found.created_by_id != user.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "Оформите возврат ещё раз")
    return True


def create_return(
    db: Session,
    order: Order,
    lines: list[ReturnLine],
    refund_method: PaymentMethod | None,
    reason: str | None,
    user: User,
    request_key: str | None = None,
) -> OrderReturn:
    """Register goods brought back after the order was handed over (partial or full)."""
    if order.status != OrderStatus.delivered:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Возврат оформляется по выданному заказу. Невыданный заказ можно изменить или отменить",
        )
    by_id = {i.id: i for i in order.items}
    for ln in lines:
        item = by_id.get(ln.order_item_id)
        if item is None:
            raise HTTPException(422, "Позиция не относится к этому заказу")
        left = item.quantity - item.returned_quantity
        if ln.quantity > left:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{item.label}: можно вернуть не больше {left} шт.",
            )
        if ln.restock and item.variant_id is None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{item.label}: товар удалён из каталога — отметьте его как брак",
            )

    ret = OrderReturn(
        order=order,
        refund_method=refund_method,
        reason=reason,
        created_by_id=user.id,
        refund_amount=Decimal(0),
        request_key=request_key,
    )
    # SQLAlchemy 2 doesn't cascade via the many-to-one backref: add it explicitly.
    db.add(ret)
    variants = lock_variants(db, (by_id[ln.order_item_id].variant_id for ln in lines if ln.restock))
    parts = []
    for ln in lines:
        item = by_id[ln.order_item_id]
        amount = item.price_applied * ln.quantity
        ret.items.append(
            OrderReturnItem(
                order_item=item, quantity=ln.quantity, restock=ln.restock, amount=amount
            )
        )
        ret.refund_amount += amount
        if ln.restock:
            move_stock(
                db,
                variants[item.variant_id],
                ln.quantity,
                StockReason.order_return,
                order=order,
                user=user,
                note=reason,
            )
        parts.append(f"{item.label} × {ln.quantity}" + ("" if ln.restock else " (брак, списано)"))

    message = f"Возврат на {fmt_money(ret.refund_amount)}: " + "; ".join(parts)
    if reason:
        message += f". Причина: {reason}"
    add_event(order, OrderEventKind.returned, message, user)
    return ret


PAYMENT_LABELS = {
    PaymentMethod.cash: "наличные",
    PaymentMethod.card: "карта",
    PaymentMethod.transfer: "Kaspi / перевод",
    PaymentMethod.other: "другое",
}
# How far back a payment may be dated: it moves money into a past day's «Итоги смены».
PAYMENT_DAYS_BACK = 31


def mark_paid(
    order: Order,
    method: PaymentMethod,
    paid_at: datetime | None,
    fiscal_receipt: str | None,
    user: User,
) -> None:
    """The customer paid an order that was not sold at the till (a site order, an order taken in
    WhatsApp): the method, when, by whom and the order's sum then; «Итоги смены» count it on the
    day of ``paid_at`` (now when not given)."""
    if order.channel == OrderChannel.store:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Продажа в магазине оплачивается при проведении"
        )
    if order.status == OrderStatus.cancelled:
        raise HTTPException(status.HTTP_409_CONFLICT, "Заказ отменён — оплату не отметить")
    if order.paid_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Оплата этого заказа уже отмечена")
    now = datetime.now(UTC)
    when = paid_at or now
    if when > now + timedelta(minutes=5):
        raise HTTPException(422, "Время оплаты ещё не наступило")
    if when < now - timedelta(days=PAYMENT_DAYS_BACK):
        raise HTTPException(
            422, f"Оплату можно отметить не раньше чем за {PAYMENT_DAYS_BACK} день до сегодня"
        )
    order.payment_method = method
    order.paid_at = when
    order.paid_by_id = user.id
    order.paid_amount = order.total_amount
    if fiscal_receipt:
        order.fiscal_receipt = fiscal_receipt
    message = f"Оплата получена: {PAYMENT_LABELS[method]}, {fmt_money(order.total_amount)}"
    if fiscal_receipt:
        message += f". Фискальный чек № {fiscal_receipt}"
    add_event(order, OrderEventKind.edited, message, user)


def unmark_paid(order: Order, user: User) -> None:
    """The owner takes a payment mark back (marked by mistake, or the money was given back
    before the order was cancelled): it leaves «Итоги смены» of its day."""
    if order.paid_at is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Оплата этого заказа не отмечена")
    order.paid_at = None
    order.paid_by_id = None
    order.paid_amount = None
    order.payment_method = None
    add_event(order, OrderEventKind.edited, "Отметка об оплате снята", user)


def placed_before(
    db: Session,
    request_key: str | None,
    channel: OrderChannel,
    user_id: int | None,
    staff_id: int | None = None,
) -> int | None:
    """The order a retried request already placed (same key), or None.

    A key belongs to the one checkout, till sale or order entered by staff that made it; it
    never opens someone else's order, so a key sent by another account (or a guest for an
    account's order) is refused. A till sale's key, and with ``staff_id`` that of an order the
    staff entered for a customer (POST /admin/orders), belongs to the staff member who sent it.
    """
    if not request_key:
        return None
    found = db.execute(
        select(Order.id, Order.channel, Order.user_id, Order.created_by_id).where(
            Order.request_key == request_key
        )
    ).first()
    if found is None:
        return None
    if channel == OrderChannel.store or staff_id is not None:
        owner, expected = found.created_by_id, staff_id if staff_id is not None else user_id
    else:
        owner, expected = found.user_id, user_id
    if found.channel != channel or owner != expected:
        raise HTTPException(status.HTTP_409_CONFLICT, "Повторите оформление ещё раз")
    return found.id
