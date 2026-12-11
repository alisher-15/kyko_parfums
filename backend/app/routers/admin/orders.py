from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from sqlalchemy import Date, String, cast, func, or_, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import (
    Order,
    OrderChannel,
    OrderItem,
    OrderReturn,
    OrderStatus,
    ProductVariant,
    User,
)
from app.permissions import require_staff
from app.schemas.admin import (
    AdminOrderBrief,
    AdminOrderOut,
    OrderCountsOut,
    OrderItemsEditIn,
    OrderStatusUpdate,
    ReturnIn,
)
from app.schemas.common import Page
from app.services import email, push
from app.services.invoice import build_invoice, invoice_filename, product_details
from app.services.orders import (
    ReturnLine,
    change_status,
    create_return,
    edit_contacts,
    edit_items,
    order_load_options,
)
from app.services.search import contains

router = APIRouter()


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
    """Partial or full return of a delivered order (store sale or website order)."""
    order = _load_order(db, order_id, lock=True)
    create_return(
        db,
        order,
        [ReturnLine(i.order_item_id, i.quantity, i.restock) for i in data.items],
        data.refund_method,
        data.reason,
        admin,
    )
    db.commit()
    return _out(db, _load_order(db, order_id))
