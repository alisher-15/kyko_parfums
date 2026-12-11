"""«Заказ поставщику»: what to order from a supplier, nothing stored.

A volume is in the order when its stock is below zero (customers ordered what the shop has not
got: the order covers the minus) or between 1 and the target minus one (it is topped up to the
target, «Пополнять до», 5 by default = the «осталось мало» level). Stock 0 is left out: most of
the catalog sits at 0 and is sold before it is bought. Decants are poured here, never ordered.
Only a volume on sale (shown, of a shown product) is topped up: a hidden one is often gone from
the range; a minus is covered all the same (customers wait for it). Units already in draft
receipts (of any supplier: ordered, not arrived yet) are taken off the suggestion, so opening
the page again doesn't order the same goods twice.

Which supplier a volume is ordered from follows the cost rule (services/suppliers.cost_of): the
main supplier when it has a price for it, else the cheapest other one; volumes no supplier has
a price for are listed apart, once: on the main supplier's page.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal

from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.availability import LOW_STOCK
from app.models import (
    DocumentStatus,
    Product,
    ProductVariant,
    StockReceipt,
    StockReceiptItem,
    Supplier,
    SupplierLink,
    SupplierPrice,
)
from app.services import sheets
from app.services.suppliers import main_supplier_id

DEFAULT_TARGET = LOW_STOCK
MAX_TARGET = 100


def suggested(stock: int, target: int, in_drafts: int = 0, on_sale: bool = True) -> int:
    """How many to order: the minus covered, else (a volume on sale) up to the target, less what
    draft receipts already bring; 0 = nothing."""
    if stock < 0:
        return max(0, -stock - in_drafts)
    if on_sale and 0 < stock < target:
        return max(0, target - stock - in_drafts)
    return 0


@dataclass
class Line:
    variant: ProductVariant
    quantity: int
    price: Decimal | None = None
    line: str | None = None
    in_drafts: int = 0


@dataclass
class OrderPlan:
    supplier: Supplier
    target: int
    lines: list[Line] = field(default_factory=list)
    no_price: list[Line] = field(default_factory=list)
    # Volumes with no price, when they are listed on another supplier's page (the main one's).
    no_price_elsewhere: int = 0
    # supplier id → lines that go to its order
    elsewhere: dict[int, int] = field(default_factory=dict)


def _variants(db: Session, ids: list[int] | None = None, target: int = DEFAULT_TARGET):
    stmt = select(ProductVariant).options(
        joinedload(ProductVariant.product).joinedload(Product.brand),
        selectinload(ProductVariant.barcodes),
    )
    if ids is not None:
        stmt = stmt.where(ProductVariant.id.in_(ids))
    else:
        stmt = stmt.join(Product, Product.id == ProductVariant.product_id).where(
            ProductVariant.is_decant.is_(False),
            or_(
                ProductVariant.stock < 0,
                (ProductVariant.stock > 0)
                & (ProductVariant.stock < target)
                & ProductVariant.is_active
                & Product.is_active,
            ),
        )
    return list(db.scalars(stmt).unique())


def in_drafts(db: Session, ids: list[int]) -> dict[int, int]:
    """Units of each volume in draft receipts: ordered, not arrived (posted) yet."""
    if not ids:
        return {}
    rows = db.execute(
        select(StockReceiptItem.variant_id, func.sum(StockReceiptItem.quantity))
        .join(StockReceipt, StockReceipt.id == StockReceiptItem.receipt_id)
        .where(StockReceipt.status == DocumentStatus.draft, StockReceiptItem.variant_id.in_(ids))
        .group_by(StockReceiptItem.variant_id)
    )
    return {variant_id: int(n) for variant_id, n in rows}


def _prices(db: Session, ids: list[int]) -> dict[int, dict[int, SupplierPrice]]:
    out: dict[int, dict[int, SupplierPrice]] = {}
    if ids:
        for sp in db.scalars(select(SupplierPrice).where(SupplierPrice.variant_id.in_(ids))):
            out.setdefault(sp.variant_id, {})[sp.supplier_id] = sp
    return out


def _link_lines(db: Session, supplier: Supplier, ids: list[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = db.execute(
        select(SupplierLink.variant_id, SupplierLink.line)
        .where(SupplierLink.supplier_id == supplier.id, SupplierLink.variant_id.in_(ids))
        .order_by(SupplierLink.id)
    )
    out: dict[int, str] = {}
    for variant_id, line in rows:
        out.setdefault(variant_id, line)
    return out


def _source(prices: dict[int, SupplierPrice], main_id: int | None) -> int | None:
    """The supplier a volume is ordered from: as its cost is taken (suppliers.cost_of)."""
    if main_id is not None and main_id in prices:
        return main_id
    if not prices:
        return None
    return min(prices.values(), key=lambda sp: (sp.price, sp.supplier_id)).supplier_id


def _sort_key(line: Line) -> tuple:
    return (line.variant.stock >= 0, line.variant.label.casefold())


def plan(db: Session, supplier: Supplier, target: int = DEFAULT_TARGET) -> OrderPlan:
    variants = _variants(db, target=target)
    ids = [v.id for v in variants]
    prices = _prices(db, ids)
    links = _link_lines(db, supplier, ids)
    drafts = in_drafts(db, ids)
    main_id = main_supplier_id(db)
    # Without a main supplier every page lists them, as before.
    lists_no_price = main_id is None or supplier.id == main_id
    out = OrderPlan(supplier=supplier, target=target)
    for v in variants:
        waiting = drafts.get(v.id, 0)
        quantity = suggested(v.stock, target, waiting, v.is_active and v.product.is_active)
        if quantity <= 0:
            continue
        own = prices.get(v.id, {})
        source = _source(own, main_id)
        if source == supplier.id:
            sp = own[supplier.id]
            out.lines.append(Line(v, quantity, sp.price, sp.line, waiting))
        elif source is None:
            if lists_no_price:
                out.no_price.append(Line(v, quantity, None, links.get(v.id), waiting))
            else:
                out.no_price_elsewhere += 1
        else:
            out.elsewhere[source] = out.elsewhere.get(source, 0) + 1
    out.lines.sort(key=_sort_key)
    out.no_price.sort(key=_sort_key)
    return out


def chosen(db: Session, supplier: Supplier, items: list[tuple[int, int]]) -> list[Line]:
    """The lines the owner kept, with this supplier's price and line name where it has them;
    unknown volumes are skipped."""
    quantities = dict(items)
    variants = {v.id: v for v in _variants(db, list(quantities))}
    prices = _prices(db, list(variants))
    links = _link_lines(db, supplier, list(variants))
    out = []
    for variant_id, quantity in items:
        v = variants.get(variant_id)
        if v is None:
            continue
        sp = prices.get(v.id, {}).get(supplier.id)
        out.append(Line(v, quantity, sp.price if sp else None, sp.line if sp else links.get(v.id)))
    return out


COLUMNS = ["Строка прайса", "Товар", "Артикул", "Штрихкод", "Остаток", "Заказать", "Цена", "Сумма"]


def to_excel(supplier: Supplier, lines: list[Line]) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Заказ"
    ws.append([f"Заказ поставщику {supplier.name}"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append(COLUMNS)
    for cell in ws[2]:
        cell.font = Font(bold=True)
    total = Decimal(0)
    for line in lines:
        v = line.variant
        amount = line.price * line.quantity if line.price is not None else None
        if amount is not None:
            total += amount
        ws.append(
            [
                line.line or "",
                v.label,
                v.sku or "",
                v.barcodes[0].code if v.barcodes else "",
                v.stock,
                line.quantity,
                float(line.price) if line.price is not None else None,
                float(amount) if amount is not None else None,
            ]
        )
    ws.append([])
    ws.append(["Итого", None, None, None, None, sum(x.quantity for x in lines), None, float(total)])
    ws.cell(row=ws.max_row, column=1).font = Font(bold=True)
    for column, width in zip("ABCDEFGH", (48, 48, 14, 16, 10, 10, 12, 14), strict=True):
        ws.column_dimensions[column].width = width
    return sheets.to_bytes(wb)
