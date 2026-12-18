"""Posting stock receipts (приёмка) and stock counts (инвентаризация)."""

from collections.abc import Iterable
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import false, func, select
from sqlalchemy.orm import Session, joinedload

from app.models import (
    Brand,
    Category,
    DocumentStatus,
    Order,
    OrderItem,
    OrderStatus,
    Product,
    ProductVariant,
    StockCount,
    StockReason,
    StockReceipt,
    SupplierPrice,
    User,
)
from app.services import categories, markups, price_history
from app.services.stock import lock_variants, move_stock, set_stock

CENT = Decimal("0.01")
# Orders whose goods have not left the shop: shipped and delivered ones are gone.
OPEN_ORDER_STATUSES = (OrderStatus.new, OrderStatus.processing)


def average_cost(
    stock_before: int, cost_before: Decimal | None, quantity: int, cost: Decimal | None
) -> Decimal | None:
    """Moving average cost of the units in stock after receiving `quantity` at `cost`.

    Units already in stock with an unknown cost are assumed to cost the same as the new ones.
    """
    if cost is None:
        return cost_before
    if cost_before is None or stock_before <= 0:
        return cost
    total = cost_before * stock_before + cost * quantity
    return (total / (stock_before + quantity)).quantize(CENT, ROUND_HALF_UP)


def receipt_note(receipt: StockReceipt) -> str:
    parts = [f"Приёмка №{receipt.id}"]
    if receipt.supplier:
        parts.append(receipt.supplier)
    if receipt.number:
        parts.append(f"накл. {receipt.number}")
    return " · ".join(parts)[:255]


def post_receipt(db: Session, receipt: StockReceipt, user: User) -> None:
    """Add the goods to stock and update average costs. The caller checks it is a draft.

    A volume with a supplier's price keeps its cost: the price lists set it
    (services/suppliers.py). A volume that gets its first cost remembers its markups."""
    price_history.label(db, f"Приёмка №{receipt.id}", user)
    variants = lock_variants(db, (i.variant_id for i in receipt.items))
    priced = set(
        db.scalars(
            select(SupplierPrice.variant_id).where(SupplierPrice.variant_id.in_(list(variants)))
        )
    )
    note = receipt_note(receipt)
    for item in receipt.items:
        variant = variants[item.variant_id]
        if variant.id not in priced:
            first = variant.cost_price is None
            variant.cost_price = average_cost(
                variant.stock, variant.cost_price, item.quantity, item.cost_price
            )
            if first and variant.cost_price is not None:
                markups.remember(variant)
        move_stock(
            db, variant, item.quantity, StockReason.receipt, user=user, receipt=receipt, note=note
        )
    receipt.status = DocumentStatus.posted
    receipt.posted_at = datetime.now(UTC)
    receipt.posted_by = user


def reserved(db: Session, variant_ids: Iterable[int | None]) -> dict[int, int]:
    """Units promised to orders that have not left the shop (new or in processing).

    Checkout already took them from `stock`, but they are still on the shelf, or owed to the
    customer when the order was a backorder.
    """
    ids = {i for i in variant_ids if i is not None}
    if not ids:
        return {}
    rows = db.execute(
        select(OrderItem.variant_id, func.sum(OrderItem.quantity))
        .join(Order, Order.id == OrderItem.order_id)
        .where(OrderItem.variant_id.in_(ids), Order.status.in_(OPEN_ORDER_STATUSES))
        .group_by(OrderItem.variant_id)
    )
    return {variant_id: int(quantity) for variant_id, quantity in rows}


def count_baseline(db: Session, variant: ProductVariant) -> int:
    """What a count line is measured against when it is counted: the stock plus the units in
    orders not shipped yet (they are still on the shelf, or owed)."""
    return variant.stock + reserved(db, [variant.id]).get(variant.id, 0)


def post_count(db: Session, count: StockCount, user: User) -> None:
    """Set the stock of every counted volume from what is physically there.

    The count includes goods set aside for orders that have not been shipped, and those are
    not for sale. A line counted at `baseline` (stock + reserved then) changes the stock by
    counted − baseline: whatever happened between the scan and the posting (a sale at the till,
    a receipt, a shipped or cancelled order) stays counted once, never undone or doubled. A line
    from before the baselines (migration 0037) sets stock = counted − reserved now. Below zero,
    the rest is owed to customers.
    """
    variants = lock_variants(db, (i.variant_id for i in count.items))
    held = reserved(db, variants)
    note = f"Пересчёт №{count.id}"
    for item in count.items:
        variant = variants[item.variant_id]
        in_orders = held.get(variant.id, 0)
        why = f"{note} · в заказах {in_orders} шт." if in_orders else note
        if item.baseline is not None:
            item.expected = item.baseline
            move_stock(
                db,
                variant,
                item.counted - item.baseline,
                StockReason.inventory,
                user=user,
                count=count,
                note=why,
                allow_backorder=True,
            )
            continue
        item.expected = variant.stock + in_orders
        set_stock(
            db,
            variant,
            item.counted - in_orders,
            StockReason.inventory,
            user=user,
            count=count,
            note=why,
            allow_backorder=True,
        )
    count.status = DocumentStatus.posted
    count.posted_at = datetime.now(UTC)
    count.posted_by = user


def _on_shelf(
    db: Session, count: StockCount, brand_id: int | None = None, category_id: int | None = None
) -> list[tuple[ProductVariant, int]]:
    """Active volumes the shop thinks are on the shelf (stock plus units in orders not shipped
    yet above 0: what the count would expect) and the count has no line for. A volume below
    that (a minus owed to customers) is left out: a 0 line would erase the minus."""
    in_orders = (
        select(OrderItem.variant_id, func.sum(OrderItem.quantity).label("held"))
        .join(Order, Order.id == OrderItem.order_id)
        .where(Order.status.in_(OPEN_ORDER_STATUSES), OrderItem.variant_id.is_not(None))
        .group_by(OrderItem.variant_id)
        .subquery()
    )
    expected = ProductVariant.stock + func.coalesce(in_orders.c.held, 0)
    counted = [i.variant_id for i in count.items if i.variant_id is not None]
    stmt = (
        select(ProductVariant, expected)
        .join(Product, Product.id == ProductVariant.product_id)
        .outerjoin(in_orders, in_orders.c.variant_id == ProductVariant.id)
        .where(ProductVariant.is_active, expected > 0)
        .options(joinedload(ProductVariant.product).joinedload(Product.brand))
    )
    if counted:
        stmt = stmt.where(ProductVariant.id.not_in(counted))
    if brand_id is not None:
        stmt = stmt.where(Product.brand_id == brand_id)
    if category_id is not None:
        ids = categories.load_tree(db).subtree_ids(category_id)
        stmt = stmt.where(Product.category_id.in_(ids) if ids else false())
    rows = [(v, int(n)) for v, n in db.execute(stmt).unique().all()]
    return sorted(rows, key=lambda r: r[0].label.casefold())


def missing_from_count(
    db: Session, count: StockCount, brand_id: int | None, category_id: int | None
) -> list[tuple[ProductVariant, int]]:
    """«Что не отсканировано» in a brand or a section (or both): see ``_on_shelf``."""
    return _on_shelf(db, count, brand_id, category_id)


def missing_scopes(
    db: Session, count: StockCount
) -> tuple[list[tuple[Brand, int]], list[tuple[Category, int]]]:
    """The brands, and the sections with everything under them, that have volumes not scanned
    yet, with how many; sections in the catalog's order."""
    rows = _on_shelf(db, count)
    by_brand: dict[int, int] = {}
    brands: dict[int, Brand] = {}
    by_category: dict[int, int] = {}
    for v, _ in rows:
        brands[v.product.brand_id] = v.product.brand
        by_brand[v.product.brand_id] = by_brand.get(v.product.brand_id, 0) + 1
        if v.product.category_id is not None:
            by_category[v.product.category_id] = by_category.get(v.product.category_id, 0) + 1
    tree = categories.load_tree(db)
    sections: list[tuple[Category, int]] = []
    stack = list(reversed(tree.children.get(None, [])))
    while stack:
        node = stack.pop()
        n = sum(by_category.get(i, 0) for i in tree.subtree_ids(node.id))
        if n:
            sections.append((node, n))
        stack.extend(reversed(tree.children.get(node.id, [])))
    return (
        sorted(((brands[i], n) for i, n in by_brand.items()), key=lambda b: b[0].name.casefold()),
        sections,
    )
