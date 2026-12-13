"""Warehouse: barcodes, stock receipts (приёмка) and stock counts (инвентаризация).

Both documents are drafts while they are filled by scanning; posting changes the stock.
"""

from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload, object_session, selectinload

from app.db import get_db
from app.models import (
    DocumentStatus,
    Product,
    ProductVariant,
    StockCount,
    StockCountItem,
    StockReceipt,
    StockReceiptItem,
    Supplier,
    SupplierPrice,
    User,
    UserRole,
)
from app.permissions import require_staff
from app.routers.admin.store import variant_item
from app.schemas.admin import AdminVariantOut, VariantSearchItem
from app.schemas.warehouse import (
    BarcodeIn,
    CountBrief,
    CountIn,
    CountLineIn,
    CountLineOut,
    CountLineUpdate,
    CountOut,
    LineSupplierPrice,
    MissingLineOut,
    MissingScope,
    MissingScopesOut,
    ReceiptBrief,
    ReceiptIn,
    ReceiptLineIn,
    ReceiptLineOut,
    ReceiptLineUpdate,
    ReceiptOut,
    ScanIn,
    ZeroLinesIn,
)
from app.services.barcodes import attach, find_variant, normalize
from app.services.warehouse import (
    count_baseline,
    missing_from_count,
    missing_scopes,
    post_count,
    post_receipt,
    reserved,
)

router = APIRouter()
# The barcode lookup alone: the till reads it too (a cashier's scan), not only the warehouse.
lookup_router = APIRouter()

VARIANT_LABEL = joinedload(ProductVariant.product).joinedload(Product.brand)


def _variant(db: Session, variant_id: int) -> ProductVariant:
    variant = db.scalar(
        select(ProductVariant)
        .where(ProductVariant.id == variant_id)
        .options(VARIANT_LABEL, selectinload(ProductVariant.barcodes))
    )
    if variant is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Объём не найден")
    return variant


def _scanned(db: Session, code: str) -> ProductVariant:
    variant = find_variant(db, code)
    if variant is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Штрихкод {normalize(code)} не найден")
    return variant


def _email(user: User | None) -> str | None:
    return user.email if user else None


# ---------- Barcodes ----------


def _owners_variant(db: Session, variant_id: int, user: User) -> AdminVariantOut:
    """The volume as the admin variant form shows it, with the cost and the markups blanked for
    staff other than the owner: they are the owner's alone, as at the till."""
    out = AdminVariantOut.model_validate(_variant(db, variant_id))
    if user.role == UserRole.admin:
        return out
    return out.model_copy(
        update={
            "cost_price": None,
            "retail_markup": None,
            "wholesale_markup": None,
            "bulk_markup": None,
        }
    )


@lookup_router.get("/barcodes/{code}", response_model=VariantSearchItem)
def lookup_barcode(code: str, db: Session = Depends(get_db), user: User = Depends(require_staff)):
    """The volume a scanned barcode (or SKU) belongs to."""
    item = variant_item(_scanned(db, code))
    return item if user.role == UserRole.admin else item.model_copy(update={"cost_price": None})


@router.post(
    "/variants/{variant_id}/barcodes",
    response_model=AdminVariantOut,
    status_code=status.HTTP_201_CREATED,
)
def add_barcode(
    variant_id: int,
    data: BarcodeIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    variant = _variant(db, variant_id)
    attach(db, variant, data.code)
    db.commit()
    return _owners_variant(db, variant_id, user)


@router.delete("/variants/{variant_id}/barcodes/{code}", response_model=AdminVariantOut)
def remove_barcode(
    variant_id: int, code: str, db: Session = Depends(get_db), user: User = Depends(require_staff)
):
    variant = _variant(db, variant_id)
    barcode = next((b for b in variant.barcodes if b.code == code), None)
    if barcode is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "У этого объёма нет такого штрихкода")
    variant.barcodes.remove(barcode)
    db.commit()
    return _owners_variant(db, variant_id, user)


# ---------- Receipts ----------


def _receipt(db: Session, receipt_id: int, *, lock: bool = False) -> StockReceipt:
    stmt = (
        select(StockReceipt)
        .where(StockReceipt.id == receipt_id)
        .options(
            selectinload(StockReceipt.items)
            .joinedload(StockReceiptItem.variant)
            .options(VARIANT_LABEL),
            joinedload(StockReceipt.created_by),
            joinedload(StockReceipt.posted_by),
        )
        .execution_options(populate_existing=True)
    )
    if lock:
        stmt = stmt.with_for_update(of=StockReceipt)
    receipt = db.scalar(stmt)
    if receipt is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Приёмка не найдена")
    return receipt


def _draft_receipt(db: Session, receipt_id: int) -> StockReceipt:
    receipt = _receipt(db, receipt_id, lock=True)
    if receipt.status != DocumentStatus.draft:
        raise HTTPException(status.HTTP_409_CONFLICT, "Приёмка уже проведена, изменить её нельзя")
    return receipt


def _owner(user: User) -> bool:
    """Purchase prices, costs and the suppliers' prices are the owner's alone: the warehouse
    receives and counts goods without them (README, «Сотрудники: кассир и склад»)."""
    return user.role == UserRole.admin


def _receipt_brief(r: StockReceipt, owner: bool) -> dict:
    return {
        "id": r.id,
        "status": r.status,
        "supplier": r.supplier,
        "number": r.number,
        "total_quantity": r.total_quantity,
        "total_cost": r.total_cost if owner else None,
        "lines": len(r.items),
        "created_at": r.created_at,
        "posted_at": r.posted_at,
        "costs_hidden": not owner,
    }


def _supplier_prices(db: Session, variant_ids: list[int]) -> dict[int, list[LineSupplierPrice]]:
    """Every supplier's price of each volume, the main supplier first; None where one has none."""
    if not variant_ids:
        return {}
    suppliers = db.scalars(select(Supplier).order_by(Supplier.is_main.desc(), Supplier.name)).all()
    known = {
        (sp.variant_id, sp.supplier_id): sp.price
        for sp in db.scalars(select(SupplierPrice).where(SupplierPrice.variant_id.in_(variant_ids)))
    }
    return {
        v: [LineSupplierPrice(supplier=s.name, price=known.get((v, s.id))) for s in suppliers]
        for v in variant_ids
    }


def _receipt_out(r: StockReceipt, user: User, touched: int | None = None) -> ReceiptOut:
    draft = r.status == DocumentStatus.draft
    owner = _owner(user)
    prices = (
        _supplier_prices(object_session(r), [i.variant_id for i in r.items if i.variant_id])
        if draft and owner
        else {}
    )
    return ReceiptOut(
        **_receipt_brief(r, owner),
        note=r.note,
        created_by_email=_email(r.created_by),
        posted_by_email=_email(r.posted_by),
        items=[
            ReceiptLineOut(
                id=i.id,
                variant_id=i.variant_id,
                label=i.label,
                sku=i.variant.sku if i.variant else None,
                quantity=i.quantity,
                cost_price=i.cost_price if owner else None,
                stock=i.variant.stock if draft and i.variant else None,
                current_cost=i.variant.cost_price if draft and owner and i.variant else None,
                supplier_prices=prices.get(i.variant_id, []),
            )
            for i in r.items
        ],
        touched_line_id=touched,
    )


def _last_cost(db: Session, variant: ProductVariant) -> Decimal | None:
    """Purchase price of the volume in the latest posted receipt, else its average cost."""
    last = db.scalar(
        select(StockReceiptItem.cost_price)
        .join(StockReceipt, StockReceipt.id == StockReceiptItem.receipt_id)
        .where(
            StockReceiptItem.variant_id == variant.id,
            StockReceiptItem.cost_price.is_not(None),
            StockReceipt.status == DocumentStatus.posted,
        )
        .order_by(StockReceipt.posted_at.desc())
        .limit(1)
    )
    return last if last is not None else variant.cost_price


def _purchase_price(db: Session, receipt: StockReceipt, variant: ProductVariant) -> Decimal | None:
    """A new line's purchase price: the price list of the receipt's supplier («Канат» in the
    «Поставщик» field; the main supplier's when the field is empty), else ``_last_cost``."""
    name = (receipt.supplier or "").strip().casefold()
    supplier = next(
        (
            s
            for s in db.scalars(select(Supplier))
            if (s.name.casefold() == name if name else s.is_main)
        ),
        None,
    )
    if supplier is not None:
        price = db.scalar(
            select(SupplierPrice.price).where(
                SupplierPrice.supplier_id == supplier.id, SupplierPrice.variant_id == variant.id
            )
        )
        if price is not None:
            return price
    return _last_cost(db, variant)


def _add_receipt_line(
    db: Session,
    receipt: StockReceipt,
    variant: ProductVariant,
    quantity: int,
    cost: Decimal | None = None,
) -> StockReceiptItem:
    line = next((i for i in receipt.items if i.variant_id == variant.id), None)
    if line is not None:
        line.quantity += quantity
        if cost is not None:
            line.cost_price = cost
        return line
    line = StockReceiptItem(
        variant=variant,
        label=variant.label,
        quantity=quantity,
        cost_price=cost if cost is not None else _purchase_price(db, receipt, variant),
    )
    receipt.items.append(line)
    return line


def _receipt_line(receipt: StockReceipt, line_id: int) -> StockReceiptItem:
    line = next((i for i in receipt.items if i.id == line_id), None)
    if line is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Строка не найдена")
    return line


def _document_number(q: str) -> int | None:
    """«12», «№12», «№ 12»: a document's number typed into a search."""
    digits = q.strip().lstrip("№#").strip()
    # ASCII only: «²» or «١» pass str.isdigit() and int() refuses some of them.
    ok = digits.isascii() and digits.isdigit() and len(digits) < 10
    return int(digits) if ok else None


@router.get("/receipts", response_model=list[ReceiptBrief])
def list_receipts(
    status_: DocumentStatus | None = Query(default=None, alias="status"),
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    """Newest first. ``q``: the supplier, the invoice number or the receipt's own number.
    Paging: ask for one more than a page (``limit``) from ``offset``; a full answer means more."""
    stmt = select(StockReceipt).options(selectinload(StockReceipt.items))
    if status_ is not None:
        stmt = stmt.where(StockReceipt.status == status_)
    if q and q.strip():
        text = q.strip()
        found = [
            StockReceipt.supplier.icontains(text, autoescape=True),
            StockReceipt.number.icontains(text, autoescape=True),
        ]
        number = _document_number(text)
        if number is not None:
            found.append(StockReceipt.id == number)
        stmt = stmt.where(or_(*found))
    stmt = stmt.order_by(StockReceipt.id.desc()).offset(offset).limit(limit)
    return [ReceiptBrief(**_receipt_brief(r, _owner(user))) for r in db.scalars(stmt)]


@router.get("/receipts/suppliers", response_model=list[str])
def receipt_suppliers(
    registered: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """For autocomplete: the suppliers with price lists (their prices fill in the purchase price),
    then the suppliers of earlier receipts, most recent first. ``registered``: the suppliers
    alone, for the receipt's supplier select («Другой…» is typed)."""
    names = list(db.scalars(select(Supplier.name).order_by(Supplier.is_main.desc(), Supplier.name)))
    if registered:
        return names
    seen = {n.casefold() for n in names}
    earlier = db.scalars(
        select(StockReceipt.supplier)
        .where(StockReceipt.supplier.is_not(None))
        .group_by(StockReceipt.supplier)
        .order_by(func.max(StockReceipt.id).desc())
        .limit(50)
    ).all()
    return names + [n for n in earlier if n.casefold() not in seen]


@router.post("/receipts", response_model=ReceiptOut, status_code=status.HTTP_201_CREATED)
def create_receipt(
    data: ReceiptIn, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    receipt = StockReceipt(**data.model_dump(), created_by=admin)
    db.add(receipt)
    db.commit()
    return _receipt_out(_receipt(db, receipt.id), admin)


@router.get("/receipts/{receipt_id}", response_model=ReceiptOut)
def get_receipt(
    receipt_id: int, db: Session = Depends(get_db), user: User = Depends(require_staff)
):
    return _receipt_out(_receipt(db, receipt_id), user)


@router.patch("/receipts/{receipt_id}", response_model=ReceiptOut)
def update_receipt(
    receipt_id: int,
    data: ReceiptIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    receipt = _draft_receipt(db, receipt_id)
    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(receipt, field, value)
    db.commit()
    return _receipt_out(_receipt(db, receipt_id), user)


@router.delete("/receipts/{receipt_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_receipt(receipt_id: int, db: Session = Depends(get_db)):
    db.delete(_draft_receipt(db, receipt_id))
    db.commit()


@router.post("/receipts/{receipt_id}/scan", response_model=ReceiptOut)
def scan_into_receipt(
    receipt_id: int,
    data: ScanIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    receipt = _draft_receipt(db, receipt_id)
    line = _add_receipt_line(db, receipt, _scanned(db, data.code), data.quantity)
    db.commit()
    return _receipt_out(_receipt(db, receipt_id), user, touched=line.id)


def _only_owner_prices(user: User) -> None:
    # A new line still gets its purchase price from the supplier's list or the last receipt
    # (_purchase_price); typing one in is the owner's.
    if not _owner(user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Закупочную цену в приёмке указывает только владелец"
        )


@router.post("/receipts/{receipt_id}/lines", response_model=ReceiptOut)
def add_receipt_line(
    receipt_id: int,
    data: ReceiptLineIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    if data.cost_price is not None:
        _only_owner_prices(user)
    receipt = _draft_receipt(db, receipt_id)
    variant = _variant(db, data.variant_id)
    line = _add_receipt_line(db, receipt, variant, data.quantity, data.cost_price)
    db.commit()
    return _receipt_out(_receipt(db, receipt_id), user, touched=line.id)


@router.patch("/receipts/{receipt_id}/lines/{line_id}", response_model=ReceiptOut)
def update_receipt_line(
    receipt_id: int,
    line_id: int,
    data: ReceiptLineUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    changes = data.model_dump(exclude_unset=True)
    if "cost_price" in changes:
        _only_owner_prices(user)
    receipt = _draft_receipt(db, receipt_id)
    line = _receipt_line(receipt, line_id)
    if changes.get("quantity") is not None:
        line.quantity = changes["quantity"]
    if "cost_price" in changes:
        line.cost_price = changes["cost_price"]
    db.commit()
    return _receipt_out(_receipt(db, receipt_id), user, touched=line.id)


@router.delete("/receipts/{receipt_id}/lines/{line_id}", response_model=ReceiptOut)
def delete_receipt_line(
    receipt_id: int,
    line_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_staff),
):
    receipt = _draft_receipt(db, receipt_id)
    receipt.items.remove(_receipt_line(receipt, line_id))
    db.commit()
    return _receipt_out(_receipt(db, receipt_id), user)


@router.post("/receipts/{receipt_id}/post", response_model=ReceiptOut)
def post_receipt_route(
    receipt_id: int, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    receipt = _draft_receipt(db, receipt_id)
    if not receipt.items:
        raise HTTPException(422, "В приёмке нет товаров")
    gone = next((i for i in receipt.items if i.variant_id is None), None)
    if gone is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Товар «{gone.label}» удалён из каталога — уберите эту строку",
        )
    post_receipt(db, receipt, admin)
    db.commit()
    return _receipt_out(_receipt(db, receipt_id), admin)


# ---------- Stock counts ----------


def _count(db: Session, count_id: int, *, lock: bool = False) -> StockCount:
    stmt = (
        select(StockCount)
        .where(StockCount.id == count_id)
        .options(
            selectinload(StockCount.items)
            .joinedload(StockCountItem.variant)
            .options(VARIANT_LABEL),
            joinedload(StockCount.created_by),
            joinedload(StockCount.posted_by),
        )
        .execution_options(populate_existing=True)
    )
    if lock:
        stmt = stmt.with_for_update(of=StockCount)
    count = db.scalar(stmt)
    if count is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Пересчёт не найден")
    return count


def _draft_count(db: Session, count_id: int) -> StockCount:
    count = _count(db, count_id, lock=True)
    if count.status != DocumentStatus.draft:
        raise HTTPException(status.HTTP_409_CONFLICT, "Пересчёт уже проведён, изменить его нельзя")
    return count


def _reserved(db: Session, c: StockCount) -> dict[int, int]:
    return reserved(db, (i.variant_id for i in c.items)) if c.status == DocumentStatus.draft else {}


def _expected(c: StockCount, item: StockCountItem, held: dict[int, int]) -> int | None:
    """What the line is compared with: at posting, else what the shop expected when the line was
    counted (a sale after the scan is not a shortage); a line from before the baselines, now."""
    if c.status == DocumentStatus.posted:
        return item.expected
    if item.variant is None:
        return None
    if item.baseline is not None:
        return item.baseline
    return item.variant.stock + held.get(item.variant.id, 0)


def _count_brief(db: Session, c: StockCount, held: dict[int, int] | None = None) -> dict:
    held = _reserved(db, c) if held is None else held
    expected = [(i.counted, _expected(c, i, held)) for i in c.items]
    return {
        "id": c.id,
        "status": c.status,
        "note": c.note,
        "lines": len(c.items),
        "difference": sum(counted - exp for counted, exp in expected if exp is not None),
        "created_at": c.created_at,
        "posted_at": c.posted_at,
    }


def _count_out(db: Session, c: StockCount, touched: int | None = None) -> CountOut:
    held = _reserved(db, c)
    return CountOut(
        **_count_brief(db, c, held),
        created_by_email=_email(c.created_by),
        posted_by_email=_email(c.posted_by),
        items=[
            CountLineOut(
                id=i.id,
                variant_id=i.variant_id,
                label=i.label,
                sku=i.variant.sku if i.variant else None,
                counted=i.counted,
                expected=_expected(c, i, held),
                reserved=held.get(i.variant_id, 0) if c.status == DocumentStatus.draft else None,
            )
            for i in c.items
        ],
        touched_line_id=touched,
    )


def _add_count_line(
    db: Session, count: StockCount, variant: ProductVariant, quantity: int
) -> StockCountItem:
    line = next((i for i in count.items if i.variant_id == variant.id), None)
    if line is None:
        line = StockCountItem(variant=variant, label=variant.label, counted=0)
        count.items.append(line)
    line.counted += quantity
    # A scan (or an added quantity) counts the shelf now: the line's total is what is there at
    # this moment, so the posting applies the difference from what the shop expects now. A sale
    # between two scans of the same volume is thus not a shortage (the second scan's baseline
    # already holds it). A typed correction (update_count_line) and «Добавить их с 0» keep it.
    line.baseline = count_baseline(db, variant)
    return line


def _count_line(count: StockCount, line_id: int) -> StockCountItem:
    line = next((i for i in count.items if i.id == line_id), None)
    if line is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Строка не найдена")
    return line


@router.get("/counts", response_model=list[CountBrief])
def list_counts(
    status_: DocumentStatus | None = Query(default=None, alias="status"),
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    """Newest first. ``q``: the note or the count's number; paging as ``GET /receipts``."""
    stmt = select(StockCount).options(
        selectinload(StockCount.items).joinedload(StockCountItem.variant)
    )
    if status_ is not None:
        stmt = stmt.where(StockCount.status == status_)
    if q and q.strip():
        text = q.strip()
        found = [StockCount.note.icontains(text, autoescape=True)]
        number = _document_number(text)
        if number is not None:
            found.append(StockCount.id == number)
        stmt = stmt.where(or_(*found))
    stmt = stmt.order_by(StockCount.id.desc()).offset(offset).limit(limit)
    return [CountBrief(**_count_brief(db, c)) for c in db.scalars(stmt)]


@router.post("/counts", response_model=CountOut, status_code=status.HTTP_201_CREATED)
def create_count(
    data: CountIn, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    count = StockCount(note=data.note, created_by=admin)
    db.add(count)
    db.commit()
    return _count_out(db, _count(db, count.id))


@router.get("/counts/{count_id}", response_model=CountOut)
def get_count(count_id: int, db: Session = Depends(get_db)):
    return _count_out(db, _count(db, count_id))


@router.patch("/counts/{count_id}", response_model=CountOut)
def update_count(count_id: int, data: CountIn, db: Session = Depends(get_db)):
    count = _draft_count(db, count_id)
    if "note" in data.model_fields_set:
        count.note = data.note
    db.commit()
    return _count_out(db, _count(db, count_id))


@router.delete("/counts/{count_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_count(count_id: int, db: Session = Depends(get_db)):
    db.delete(_draft_count(db, count_id))
    db.commit()


@router.post("/counts/{count_id}/scan", response_model=CountOut)
def scan_into_count(count_id: int, data: ScanIn, db: Session = Depends(get_db)):
    count = _draft_count(db, count_id)
    line = _add_count_line(db, count, _scanned(db, data.code), data.quantity)
    db.commit()
    return _count_out(db, _count(db, count_id), touched=line.id)


@router.post("/counts/{count_id}/lines", response_model=CountOut)
def add_count_line(count_id: int, data: CountLineIn, db: Session = Depends(get_db)):
    count = _draft_count(db, count_id)
    line = _add_count_line(db, count, _variant(db, data.variant_id), data.quantity)
    db.commit()
    return _count_out(db, _count(db, count_id), touched=line.id)


@router.patch("/counts/{count_id}/lines/{line_id}", response_model=CountOut)
def update_count_line(
    count_id: int, line_id: int, data: CountLineUpdate, db: Session = Depends(get_db)
):
    count = _draft_count(db, count_id)
    line = _count_line(count, line_id)
    # A typed number fixes what was counted then (a miscount), not a new count of the shelf: the
    # baseline stays the scan's, so a sale since the scan is still applied once at posting.
    line.counted = data.counted
    db.commit()
    return _count_out(db, _count(db, count_id), touched=line.id)


@router.delete("/counts/{count_id}/lines/{line_id}", response_model=CountOut)
def delete_count_line(count_id: int, line_id: int, db: Session = Depends(get_db)):
    count = _draft_count(db, count_id)
    count.items.remove(_count_line(count, line_id))
    db.commit()
    return _count_out(db, _count(db, count_id))


def _missing_line(v: ProductVariant, expected: int) -> MissingLineOut:
    return MissingLineOut(
        variant_id=v.id,
        product_id=v.product_id,
        label=v.label,
        sku=v.sku,
        expected=expected,
    )


@router.get("/counts/{count_id}/missing", response_model=list[MissingLineOut])
def count_missing(
    count_id: int,
    brand_id: int | None = Query(default=None),
    category_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
):
    """«Что не отсканировано»: the brand's or section's active volumes that should be on the
    shelf (stock plus units in orders not shipped yet above 0) and have no line in the count."""
    if brand_id is None and category_id is None:
        raise HTTPException(422, "Выберите бренд или раздел")
    count = _count(db, count_id)
    return [
        _missing_line(v, expected)
        for v, expected in missing_from_count(db, count, brand_id, category_id)
    ]


@router.get("/counts/{count_id}/missing/scopes", response_model=MissingScopesOut)
def count_missing_scopes(count_id: int, db: Session = Depends(get_db)):
    """The brands and sections that have volumes not scanned yet, with how many."""
    count = _count(db, count_id)
    brands, sections = missing_scopes(db, count)
    return MissingScopesOut(
        brands=[MissingScope(id=b.id, name=b.name, missing=n) for b, n in brands],
        categories=[
            MissingScope(id=c.id, name=c.name, parent_id=c.parent_id, missing=n)
            for c, n in sections
        ],
    )


@router.post("/counts/{count_id}/zero-lines", response_model=CountOut)
def add_zero_lines(count_id: int, data: ZeroLinesIn, db: Session = Depends(get_db)):
    """«Добавить их с 0»: the listed volumes as counted 0 (not found on the shelf). A volume the
    count already has keeps its line untouched (its count and baseline: a list on screen may be
    older than the scan)."""
    count = _draft_count(db, count_id)
    ids = list(dict.fromkeys(data.variant_ids))
    variants = {
        v.id: v
        for v in db.scalars(
            select(ProductVariant).where(ProductVariant.id.in_(ids)).options(VARIANT_LABEL)
        )
    }
    if len(variants) != len(ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Объём не найден")
    # Checked again here: the list on screen may be old. A volume below zero (stock plus units
    # in open orders) is owed to customers, and a 0 line would erase that at posting.
    held = reserved(db, ids)
    had = {i.variant_id for i in count.items}
    added = skipped = 0
    for variant_id in ids:
        if variant_id in had:
            continue
        if variants[variant_id].stock + held.get(variant_id, 0) < 0:
            skipped += 1
            continue
        added += 1
        _add_count_line(db, count, variants[variant_id], 0)
    db.commit()
    out = _count_out(db, _count(db, count_id))
    out.zero_added, out.zero_skipped = added, skipped
    return out


@router.post("/counts/{count_id}/post", response_model=CountOut)
def post_count_route(
    count_id: int, db: Session = Depends(get_db), admin: User = Depends(require_staff)
):
    count = _draft_count(db, count_id)
    if not count.items:
        raise HTTPException(422, "В пересчёте нет товаров")
    gone = next((i for i in count.items if i.variant_id is None), None)
    if gone is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Товар «{gone.label}» удалён из каталога — уберите эту строку",
        )
    post_count(db, count, admin)
    db.commit()
    return _count_out(db, _count(db, count_id))
