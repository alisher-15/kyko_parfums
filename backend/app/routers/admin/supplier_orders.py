"""«Заказ поставщику» (reached from «Приёмка»): what to order, as Excel or as a draft receipt.

Nothing is stored but the receipt; see services/supplier_orders.py for the rule.
"""

from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.db import get_db
from app.deps import require_admin
from app.models import (
    DocumentStatus,
    ProductVariant,
    StockReceipt,
    StockReceiptItem,
    Supplier,
    SupplierPrice,
    User,
)
from app.routers.admin.warehouse import VARIANT_LABEL, _receipt, _receipt_out
from app.schemas.supplier_orders import (
    OrderLineOut,
    OrderReceiptIn,
    OtherSupplierLines,
    SupplierOrderOut,
)
from app.schemas.warehouse import ReceiptOut
from app.services import supplier_orders as svc

router = APIRouter()

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _supplier(db: Session, supplier_id: int) -> Supplier:
    supplier = db.get(Supplier, supplier_id)
    if supplier is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Поставщик не найден")
    return supplier


def _line_out(line: svc.Line) -> OrderLineOut:
    v = line.variant
    return OrderLineOut(
        variant_id=v.id,
        product_id=v.product_id,
        label=v.label,
        sku=v.sku,
        barcode=v.barcodes[0].code if v.barcodes else None,
        stock=v.stock,
        quantity=line.quantity,
        price=line.price,
        line=line.line,
        in_drafts=line.in_drafts,
    )


def _last_costs(db: Session, ids: list[int]) -> dict[int, Decimal]:
    """Each volume's purchase price in its latest posted receipt (warehouse._last_cost)."""
    if not ids:
        return {}
    rows = db.execute(
        select(StockReceiptItem.variant_id, StockReceiptItem.cost_price)
        .join(StockReceipt, StockReceipt.id == StockReceiptItem.receipt_id)
        .where(
            StockReceiptItem.variant_id.in_(ids),
            StockReceiptItem.cost_price.is_not(None),
            StockReceipt.status == DocumentStatus.posted,
        )
        .order_by(StockReceiptItem.variant_id, StockReceipt.posted_at.desc())
        .distinct(StockReceiptItem.variant_id)
    )
    return {variant_id: cost for variant_id, cost in rows}


def _items(text: str) -> list[tuple[int, int]]:
    """«12:3,15:1»: volume id and quantity."""
    out: list[tuple[int, int]] = []
    for part in text.split(","):
        if not part.strip():
            continue
        try:
            variant_id, quantity = (int(x) for x in part.split(":"))
        except ValueError as e:
            raise HTTPException(422, "Строки заказа: «id:количество» через запятую") from e
        if quantity < 1 or quantity > 100_000:
            raise HTTPException(422, "Количество — от 1 до 100 000")
        out.append((variant_id, quantity))
    return out


@router.get("/supplier-orders/{supplier_id}", response_model=SupplierOrderOut)
def supplier_order(
    supplier_id: int,
    target: int = Query(default=svc.DEFAULT_TARGET, ge=1, le=svc.MAX_TARGET),
    db: Session = Depends(get_db),
):
    """What to order from the supplier now: minus covered, low stock topped up to ``target``."""
    supplier = _supplier(db, supplier_id)
    plan = svc.plan(db, supplier, target)
    suppliers = db.query(Supplier).all()
    names = {s.id: s.name for s in suppliers}
    main = next((s for s in suppliers if s.is_main), None)
    return SupplierOrderOut(
        supplier_id=supplier.id,
        supplier=supplier.name,
        is_main=supplier.is_main,
        target=target,
        lines=[_line_out(x) for x in plan.lines],
        no_price=[_line_out(x) for x in plan.no_price],
        no_price_elsewhere=plan.no_price_elsewhere,
        main_supplier_id=main.id if main else None,
        main_supplier=main.name if main else None,
        elsewhere=[
            OtherSupplierLines(supplier_id=sid, supplier=names.get(sid, ""), lines=n)
            for sid, n in sorted(plan.elsewhere.items(), key=lambda x: names.get(x[0], ""))
        ],
    )


@router.get("/supplier-orders/{supplier_id}/export")
def export_supplier_order(
    supplier_id: int,
    target: int = Query(default=svc.DEFAULT_TARGET, ge=1, le=svc.MAX_TARGET),
    items: str | None = Query(default=None, max_length=40_000),
    db: Session = Depends(get_db),
):
    """The order as Excel: the lines the owner kept (``items`` «id:количество,…»), else the
    suggested ones."""
    supplier = _supplier(db, supplier_id)
    if items is not None:
        lines = svc.chosen(db, supplier, _items(items))
    else:
        lines = svc.plan(db, supplier, target).lines
    return Response(
        content=svc.to_excel(supplier, lines),
        media_type=XLSX,
        headers={"Content-Disposition": 'attachment; filename="order.xlsx"'},
    )


@router.post(
    "/supplier-orders/{supplier_id}/receipt",
    response_model=ReceiptOut,
    status_code=status.HTTP_201_CREATED,
)
def receipt_from_order(
    supplier_id: int,
    data: OrderReceiptIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """«Создать приёмку»: a draft receipt from this supplier with the lines and quantities kept;
    each purchase price as a receipt line gets it (this supplier's price list, else the last
    receipt or the cost)."""
    supplier = _supplier(db, supplier_id)
    receipt = StockReceipt(
        supplier=supplier.name, number=data.number, note="Заказ поставщику", created_by=admin
    )
    db.add(receipt)
    quantities: dict[int, int] = {}
    for item in data.items:
        quantities[item.variant_id] = quantities.get(item.variant_id, 0) + item.quantity
    # A few queries for the whole order, not a few per line (up to 2000 lines).
    variants = {
        v.id: v
        for v in db.scalars(
            select(ProductVariant)
            .where(ProductVariant.id.in_(quantities))
            .options(VARIANT_LABEL, selectinload(ProductVariant.barcodes))
        )
    }
    if len(variants) != len(quantities):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Объём не найден")
    prices = dict(
        db.execute(
            select(SupplierPrice.variant_id, SupplierPrice.price).where(
                SupplierPrice.supplier_id == supplier.id,
                SupplierPrice.variant_id.in_(quantities),
            )
        ).all()
    )
    last = _last_costs(db, [i for i in quantities if i not in prices])
    for variant_id, quantity in quantities.items():
        variant = variants[variant_id]
        # As a receipt line prices itself (warehouse._purchase_price): the supplier's price
        # list, else the last posted receipt, else the cost.
        cost = prices.get(variant_id)
        if cost is None:
            cost = last.get(variant_id, variant.cost_price)
        receipt.items.append(
            StockReceiptItem(
                variant=variant, label=variant.label, quantity=quantity, cost_price=cost
            )
        )
    db.commit()
    return _receipt_out(_receipt(db, receipt.id), admin)
