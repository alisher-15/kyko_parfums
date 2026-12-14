import re
from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from sqlalchemy import Date, String, cast, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import (
    Order,
    OrderChannel,
    OrderEventKind,
    OrderItem,
    OrderReturn,
    OrderStatus,
    ProductVariant,
    TakenVia,
    User,
    UserRole,
)
from app.permissions import STAFF, Area, may, require_staff
from app.routers.orders import quote_out
from app.schemas.admin import (
    AdminOrderBrief,
    AdminOrderOut,
    NewOrderIn,
    NewOrderQuoteIn,
    OrderCountsOut,
    OrderItemsEditIn,
    OrderPaymentIn,
    OrderStatusUpdate,
    ReturnIn,
)
from app.schemas.common import Page
from app.schemas.orders import QuoteOut
from app.services import email, push
from app.services.invoice import build_invoice, invoice_filename, product_details
from app.services.orders import (
    ReturnLine,
    add_event,
    change_status,
    create_return,
    edit_contacts,
    edit_items,
    fmt_money,
    mark_paid,
    order_load_options,
    placed_before,
    quote_items,
    returned_before,
    take_lines,
    unmark_paid,
)
from app.services.search import contains

router = APIRouter()


def _till_staff(user: User, what: str) -> None:
    """Money changes hands: the owner's and the cashiers' (not the warehouse's)."""
    if not may(user.role, Area.till):
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"{what} может только владелец или кассир")


def _load_order(db: Session, order_id: int, lock: bool = False) -> Order:
    stmt = select(Order).where(Order.id == order_id)
    if lock:
        stmt = stmt.with_for_update(of=Order)
    order = db.scalar(stmt.options(*order_load_options()).execution_options(populate_existing=True))
    if order is None:
        raise HTTPException(404, "Заказ не найден")
    return order


def _out(db: Session, order: Order) -> AdminOrderOut:
    ids = {i.variant_id for i in order.items if i.variant_id is not None}
    rows = db.execute(
        select(ProductVariant.id, ProductVariant.stock).where(ProductVariant.id.in_(ids))
    )
    stock = {variant_id: s for variant_id, s in rows}
    out = AdminOrderOut.model_validate(order)
    details = product_details(db, order.items)
    for item in out.items:
        item.product_type, item.gender = details.get(item.product_id, (None, None))
    return out.model_copy(update={"variant_stock": stock})


def _filters(
    q: str | None,
    channel: OrderChannel | None,
    user_id: int | None,
    date_from: date | None,
    date_to: date | None,
    has_returns: bool | None,
) -> list:
    """The list's conditions but the status (the status buttons count by these)."""
    conds = []
    if channel is not None:
        conds.append(Order.channel == channel)
    if user_id is not None:
        conds.append(Order.user_id == user_id)
    if date_from is not None or date_to is not None:
        # Days as the shop lives them (settings.timezone), both ends inclusive.
        day = cast(func.timezone(get_settings().timezone, Order.created_at), Date)
        if date_from is not None:
            conds.append(day >= date_from)
        if date_to is not None:
            conds.append(day <= date_to)
    if has_returns is not None:
        returned = select(OrderReturn.id).where(OrderReturn.order_id == Order.id).exists()
        conds.append(returned if has_returns else ~returned)
    if q and q.strip():
        like = contains(q)
        conds.append(
            or_(
                cast(Order.id, String) == q.strip().lstrip("#"),
                User.email.ilike(like),
                Order.contact_name.ilike(like),
                Order.contact_phone.ilike(like),
            )
        )
    return conds


@router.get("/orders", response_model=Page[AdminOrderBrief])
def list_orders(
    q: str | None = Query(default=None, max_length=200),
    status: OrderStatus | None = None,
    channel: OrderChannel | None = None,
    user_id: int | None = None,
    # Optional, inclusive, in the shop's time zone (none = all time, as before).
    date_from: date | None = None,
    date_to: date | None = None,
    # Only orders with a return (true) or without one (false).
    has_returns: bool | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    conds = _filters(q, channel, user_id, date_from, date_to, has_returns)
    if status is not None:
        conds.append(Order.status == status)
    # Outer join: store sales may have no customer account.
    base = select(Order.id).outerjoin(User, User.id == Order.user_id).where(*conds)
    total = db.scalar(select(func.count()).select_from(base.subquery())) or 0

    items_count = (
        select(func.coalesce(func.sum(OrderItem.quantity), 0))
        .where(OrderItem.order_id == Order.id)
        .scalar_subquery()
    )
    returned = (
        select(func.coalesce(func.sum(OrderReturn.refund_amount), 0))
        .where(OrderReturn.order_id == Order.id)
        .scalar_subquery()
    )
    backorder = (
        select(OrderItem.id)
        .where(OrderItem.order_id == Order.id, OrderItem.backordered > 0, OrderItem.quantity > 0)
        .exists()
    )
    rows = db.execute(
        select(Order, User.email, items_count, returned, backorder)
        .outerjoin(User, User.id == Order.user_id)
        .where(*conds)
        .order_by(Order.created_at.desc(), Order.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    items = [
        AdminOrderBrief(
            id=o.id,
            channel=o.channel,
            status=o.status,
            total_amount=o.total_amount,
            returned_amount=ret,
            customer_role=o.customer_role,
            payment_method=o.payment_method,
            contact_name=o.contact_name,
            contact_phone=o.contact_phone,
            user_email=email,
            items_count=cnt,
            has_backorder=has_backorder,
            created_at=o.created_at,
            user_id=o.user_id,
            taken_via=o.taken_via,
            paid_at=o.paid_at,
        )
        for o, email, cnt, ret, has_backorder in rows
    ]
    return Page(items=items, total=total, page=page, page_size=page_size)


@router.get("/orders/counts", response_model=OrderCountsOut)
def order_counts(
    q: str | None = Query(default=None, max_length=200),
    channel: OrderChannel | None = None,
    user_id: int | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    has_returns: bool | None = None,
    db: Session = Depends(get_db),
):
    """How many orders each status button would show with the other filters as they are."""
    conds = _filters(q, channel, user_id, date_from, date_to, has_returns)
    by_status = {s.value: 0 for s in OrderStatus}
    rows = db.execute(
        select(Order.status, func.count(Order.id))
        .outerjoin(User, User.id == Order.user_id)
        .where(*conds)
        .group_by(Order.status)
    )
    for st, cnt in rows:
        by_status[st.value] = cnt
    return OrderCountsOut(total=sum(by_status.values()), by_status=by_status)


@router.get("/orders/{order_id}", response_model=AdminOrderOut)
def get_order(order_id: int, db: Session = Depends(get_db)):
    return _out(db, _load_order(db, order_id))


@router.get("/orders/{order_id}/invoice.xlsx")
def order_invoice(order_id: int, db: Session = Depends(get_db)):
    """Delivery note to print and put in the parcel."""
    order = _load_order(db, order_id)
    return Response(
        content=build_invoice(order, product_details(db, order.items)),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{invoice_filename(order)}"'},
    )


@router.patch("/orders/{order_id}", response_model=AdminOrderOut)
def update_order(
    order_id: int,
    data: OrderStatusUpdate,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    admin: User = Depends(require_staff),
):
    order = _load_order(db, order_id, lock=True)
    changes = data.model_dump(exclude_unset=True)
    was = order.status
    # The contacts first: an address fixed in the same request as «Отправлен» still counts.
    edit_contacts(order, changes, admin)
    if changes.get("status") is not None:
        change_status(db, order, changes["status"], admin)
    if "admin_note" in changes:
        order.admin_note = changes["admin_note"]
    # Sent = set (blank = cleared, a number typed by mistake); left out = no change.
    if "fiscal_receipt" in changes and changes["fiscal_receipt"] != order.fiscal_receipt:
        receipt = changes["fiscal_receipt"]
        _till_staff(admin, "Номер фискального чека записать")
        order.fiscal_receipt = receipt
        message = f"Фискальный чек № {receipt}" if receipt else "Номер фискального чека убран"
        add_event(order, OrderEventKind.edited, message, admin)
    db.commit()
    updated = _load_order(db, order_id)
    # The customer hears about the new status by email, after the response.
    to = email.recipient(updated)
    news = email.order_status(updated) if updated.status != was else None
    if to and news and email.enabled():
        background.add_task(email.send_email, to, *news)
    # And on the phones where the customer has the app (services/push.py).
    note = push.order_status(updated) if updated.status != was else None
    tokens = push.tokens_for(db, updated.user_id) if note and push.enabled() else []
    if note and tokens:
        background.add_task(push.send, tokens, *note, {"order_id": updated.id})
    return _out(db, updated)


@router.patch("/orders/{order_id}/items", response_model=AdminOrderOut)
def edit_order_items(
    order_id: int,
    data: OrderItemsEditIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_staff),
):
    """Before the order is shipped: lower, raise or remove lines and add volumes
    (services/orders.edit_items). Freed stock goes back; taken stock may run into a backorder."""
    order = _load_order(db, order_id, lock=True)
    edit_items(
        db,
        order,
        {i.order_item_id: i.quantity for i in data.items},
        data.reason,
        admin,
        add={a.variant_id: a.quantity for a in data.add},
    )
    if data.dry_run:
        # The preview: the order as the edit would leave it, then nothing of it is kept.
        db.flush()
        out = _out(db, order)
        db.rollback()
        return out
    db.commit()
    return _out(db, _load_order(db, order_id))


@router.post(
    "/orders/{order_id}/returns",
    response_model=AdminOrderOut,
    status_code=status.HTTP_201_CREATED,
)
def create_order_return(
    order_id: int,
    data: ReturnIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_staff),
):
    """Partial or full return of a delivered order (store sale or website order). The money
    leaves the drawer: the owner's and the cashiers' to give. A retry with the same
    ``request_key`` returns the order with the return already recorded."""
    _till_staff(admin, "Оформить возврат")
    order = _load_order(db, order_id, lock=True)
    if returned_before(db, data.request_key, order, admin):
        return _out(db, order)
    create_return(
        db,
        order,
        [ReturnLine(i.order_item_id, i.quantity, i.restock) for i in data.items],
        data.refund_method,
        data.reason,
        admin,
        request_key=data.request_key,
    )
    try:
        db.commit()
    except IntegrityError:
        # The same press sent twice at once (the order lock makes it rare): recorded once.
        db.rollback()
        order = _load_order(db, order_id)
        if not returned_before(db, data.request_key, order, admin):
            raise
    return _out(db, _load_order(db, order_id))


@router.post("/orders/{order_id}/payment", response_model=AdminOrderOut)
def mark_order_paid(
    order_id: int,
    data: OrderPaymentIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_staff),
):
    """«Отметить оплату» of an order not sold at the till: the method, the time and the fiscal
    check's number; «Итоги смены» count it on the day it was paid."""
    _till_staff(admin, "Отметить оплату")
    order = _load_order(db, order_id, lock=True)
    mark_paid(order, data.method, data.paid_at, data.fiscal_receipt, admin)
    db.commit()
    return _out(db, _load_order(db, order_id))


@router.delete("/orders/{order_id}/payment", response_model=AdminOrderOut)
def unmark_order_paid(
    order_id: int, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    """The owner takes a payment mark back; it leaves «Итоги смены» of its day."""
    if admin.role != UserRole.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Снять отметку об оплате может владелец")
    order = _load_order(db, order_id, lock=True)
    unmark_paid(order, admin)
    db.commit()
    return _out(db, _load_order(db, order_id))


VIA_EVENT = {
    TakenVia.whatsapp: "Заказ принят в WhatsApp и оформлен менеджером",
    TakenVia.instagram: "Заказ принят в Instagram и оформлен менеджером",
    TakenVia.phone: "Заказ принят по телефону и оформлен менеджером",
    TakenVia.other: "Заказ оформлен менеджером",
}


def _new_order_buyer(db: Session, customer_id: int | None) -> User | None:
    if customer_id is None:
        return None
    customer = db.get(User, customer_id)
    if customer is None or not customer.is_active:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Покупатель не найден")
    if customer.role in STAFF:
        # A staff account is not a customer's: the order would be the employee's, in their
        # «Мои заказы» and their account, and the customer the manager meant would have none.
        raise HTTPException(
            422, "Это аккаунт сотрудника — выберите покупателя или оформите заказ на гостя"
        )
    return customer


@router.post("/orders/quote", response_model=QuoteOut)
def quote_new_order(
    data: NewOrderQuoteIn, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    """The prices «Новый заказ» shows: the customer's (their role, today's promotions, the
    pricing settings), worked out as their own checkout would."""
    _till_staff(admin, "Оформить заказ")
    customer = _new_order_buyer(db, data.customer_id)
    role = customer.role if customer else UserRole.retail
    quote, unavailable = quote_items(db, {i.variant_id: i.quantity for i in data.items}, role)
    return quote_out(quote, unavailable)


@router.post("/orders", response_model=AdminOrderOut, status_code=status.HTTP_201_CREATED)
def create_order_for_customer(
    data: NewOrderIn, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    """«Новый заказ»: an order a customer made in WhatsApp, Instagram or by phone, entered by the
    owner or a cashier. It is a checkout made for them: their prices, stock taken (what the shop
    lacks goes into a backorder), status «Новый»; no Telegram, push or email about it."""
    _till_staff(admin, "Оформить заказ")
    again = placed_before(db, data.request_key, OrderChannel.online, None, staff_id=admin.id)
    if again is not None:
        return _out(db, _load_order(db, again))
    customer = _new_order_buyer(db, data.customer_id)
    name = data.contact_name or (customer.full_name if customer else None)
    phone = data.contact_phone or (customer.phone if customer else None)
    if customer is None and not name:
        raise HTTPException(422, "Укажите имя покупателя или выберите его из списка")
    if customer is None and not 10 <= len(re.sub(r"\D", "", phone or "")) <= 15:
        raise HTTPException(422, "Укажите телефон покупателя полностью, например +7 700 123 45 67")
    role = customer.role if customer else UserRole.retail
    quote, missing = quote_items(
        db, {i.variant_id: i.quantity for i in data.items}, role, lock=True
    )
    if missing:
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            {"message": "Некоторые товары больше не продаются", "variant_ids": missing},
        )
    if data.expected_total is not None and data.expected_total != quote.total:
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Сумма заказа изменилась: теперь {fmt_money(quote.total)}. Проверьте и оформите "
            "ещё раз.",
        )
    order = Order(
        user_id=customer.id if customer else None,
        channel=OrderChannel.online,
        status=OrderStatus.new,
        total_amount=quote.total,
        customer_role=role,
        created_by_id=admin.id,
        contact_name=name,
        contact_phone=phone,
        contact_email=customer.email if customer else None,
        delivery_city=data.delivery_city,
        delivery_address=data.delivery_address,
        admin_note=data.admin_note,
        taken_via=data.taken_via,
        request_key=data.request_key,
    )
    take_lines(db, order, quote, admin)
    add_event(order, OrderEventKind.created, VIA_EVENT[data.taken_via], admin)
    db.add(order)
    try:
        db.commit()
    except IntegrityError:
        # The same order sent twice at once: the other request placed it.
        db.rollback()
        again = placed_before(db, data.request_key, OrderChannel.online, None, staff_id=admin.id)
        if again is None:
            raise
        return _out(db, _load_order(db, again))
    return _out(db, _load_order(db, order.id))
