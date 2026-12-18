from collections.abc import Iterable

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    Order,
    OrderItem,
    ProductVariant,
    StockCount,
    StockCountItem,
    StockMovement,
    StockReason,
    StockReceipt,
    StockReceiptItem,
    User,
)

# What deleting a volume would lose: its stock, or the rows that point at it. Stock movements go
# with the volume (ON DELETE CASCADE), order, receipt and count lines lose their link to it, so a
# volume with any of them is hidden («Показывать на сайте» off), never deleted. Price changes and
# supplier links are not history here: they mean nothing without stock or documents (a card made
# by mistake can go after a price fix), and they are deleted with the volume.
_HISTORY = (
    ("движения склада", StockMovement.variant_id),
    ("заказы", OrderItem.variant_id),
    ("приёмки", StockReceiptItem.variant_id),
    ("пересчёты", StockCountItem.variant_id),
)


def variant_history(db: Session, variants: Iterable[ProductVariant]) -> dict[int, list[str]]:
    """Why each volume can't be deleted (empty: it can): the admin's delete of a volume or a
    product and «Отменить» of a card made from a price line. A volume with no history, like the
    empty decants a new perfume gets or a volume just added by mistake, can go."""
    found: dict[int, list[str]] = {v.id: [] for v in variants}
    for v in variants:
        if v.stock:
            found[v.id].append(f"остаток {v.stock} шт.")
    ids = list(found)
    if ids:
        for what, column in _HISTORY:
            for variant_id in db.scalars(select(column).where(column.in_(ids)).distinct()):
                found[variant_id].append(what)
    return found


def move_stock(
    db: Session,
    variant: ProductVariant,
    delta: int,
    reason: StockReason,
    *,
    order: Order | None = None,
    user: User | None = None,
    note: str | None = None,
    receipt: StockReceipt | None = None,
    count: StockCount | None = None,
    allow_backorder: bool = False,
) -> None:
    """Change a variant's stock and write the change to the journal.

    Every stock change goes through here. The caller is responsible for locking the variant row
    (SELECT ... FOR UPDATE) when concurrent changes are possible, and for committing.
    Stock goes below zero only with ``allow_backorder``: online orders may take more than the
    shop has, and the minus is what customers are owed. Adding stock never fails, even when it
    leaves a minus (a cancelled backorder, a receipt smaller than what is owed).
    """
    if delta == 0:
        return
    new_stock = (variant.stock or 0) + delta
    if delta < 0 and new_stock < 0 and not allow_backorder:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Недостаточно товара на складе: в наличии {max(variant.stock or 0, 0)} шт.",
        )
    variant.stock = new_stock
    db.add(
        StockMovement(
            variant=variant,
            delta=delta,
            stock_after=new_stock,
            reason=reason,
            order=order,
            user=user,
            note=note,
            receipt_id=receipt.id if receipt else None,
            count_id=count.id if count else None,
        )
    )


def set_stock(
    db: Session,
    variant: ProductVariant,
    new_stock: int,
    reason: StockReason,
    *,
    user: User | None = None,
    note: str | None = None,
    count: StockCount | None = None,
    allow_backorder: bool = False,
) -> None:
    """Set an absolute stock value (admin edit, import, stock count) and journal the difference."""
    move_stock(
        db,
        variant,
        new_stock - (variant.stock or 0),
        reason,
        user=user,
        note=note,
        count=count,
        allow_backorder=allow_backorder,
    )


def lock_variants(db: Session, variant_ids: Iterable[int | None]) -> dict[int, ProductVariant]:
    """SELECT ... FOR UPDATE in id order (no deadlocks), re-reading rows already in the session."""
    ids = sorted({i for i in variant_ids if i is not None})
    if not ids:
        return {}
    stmt = (
        select(ProductVariant)
        .where(ProductVariant.id.in_(ids))
        .order_by(ProductVariant.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return {v.id: v for v in db.scalars(stmt)}
