from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from sqlalchemy import and_, delete, false, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload

from app import availability
from app.db import get_db
from app.deps import require_admin
from app.models import (
    Brand,
    Category,
    CategoryKind,
    Gender,
    PriceChange,
    Product,
    ProductVariant,
    StockMovement,
    StockReason,
    User,
    VariantBarcode,
    promotion_brands,
    volume_label,
)
from app.schemas.admin import (
    AdminProductOut,
    AdminVariantOut,
    BrandIn,
    BrandMergeIn,
    BrandUpdate,
    DecantBulkIn,
    DecantBulkOut,
    DecantBulkPrice,
    DecantBulkRow,
    DecantPricesIn,
    DecantPricesOut,
    FieldValue,
    FieldValuesOut,
    PriceChangeOut,
    ProductIn,
    ProductsBulkAction,
    ProductsBulkIn,
    ProductsBulkOut,
    ProductUpdate,
    StockMovementOut,
    VariantIn,
    VariantUpdate,
    check_price_order,
)
from app.schemas.catalog import BrandOut
from app.schemas.common import Page
from app.services import (
    barcodes,
    categories,
    decant_composite,
    decant_prices,
    decants,
    markups,
    price_history,
)
from app.services.importer import build_export, product_key
from app.services.search import contains, product_name_match
from app.services.stock import set_stock, variant_history

router = APIRouter()


def _commit(db: Session, conflict_message: str) -> None:
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, conflict_message) from e


# ---------- Brands ----------


@router.get("/brands", response_model=list[BrandOut])
def list_brands(
    q: str | None = None,
    category_id: int | None = None,
    db: Session = Depends(get_db),
):
    """Every brand with its products (hidden ones too). With `category_id` the count is of the
    products in that node's subtree (0 = products not placed in a section); the brands are all
    listed still, so the products list's brand filter can narrow to the chosen section."""
    joined = Product.brand_id == Brand.id
    if category_id == 0:
        joined = and_(joined, Product.category_id.is_(None))
    elif category_id is not None:
        ids = categories.load_tree(db).subtree_ids(category_id)
        joined = and_(joined, Product.category_id.in_(ids)) if ids else false()
    stmt = (
        select(Brand, func.count(Product.id))
        .outerjoin(Product, joined)
        .group_by(Brand.id)
        .order_by(Brand.name)
    )
    if q:
        stmt = stmt.where(Brand.name.ilike(contains(q)))
    return [BrandOut.of(b, c) for b, c in db.execute(stmt).all()]


@router.post("/brands", response_model=BrandOut, status_code=status.HTTP_201_CREATED)
def create_brand(data: BrandIn, db: Session = Depends(get_db)):
    # Unset, is_top is the column's default: a top house by its name.
    brand = Brand(**data.model_dump(exclude_none=True))
    db.add(brand)
    _commit(db, "Бренд с таким названием уже существует")
    return BrandOut.of(brand, 0)


@router.patch("/brands/{brand_id}", response_model=BrandOut)
def update_brand(brand_id: int, data: BrandUpdate, db: Session = Depends(get_db)):
    brand = db.get(Brand, brand_id)
    if brand is None:
        raise HTTPException(404, "Бренд не найден")
    for k, v in data.model_dump(exclude_unset=True).items():
        if k == "is_top" and v is None:
            continue
        setattr(brand, k, v.strip() if k == "name" and v else v)
    _commit(db, "Бренд с таким названием уже существует")
    count = db.scalar(select(func.count(Product.id)).where(Product.brand_id == brand.id)) or 0
    return BrandOut.of(brand, count)


@router.delete("/brands/{brand_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_brand(brand_id: int, db: Session = Depends(get_db)):
    brand = db.get(Brand, brand_id)
    if brand is None:
        raise HTTPException(404, "Бренд не найден")
    if db.scalar(select(func.count(Product.id)).where(Product.brand_id == brand_id)):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "У бренда есть товары — сначала удалите или перенесите их"
        )
    db.delete(brand)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/brands/{brand_id}/merge", response_model=BrandOut)
def merge_brand(brand_id: int, data: BrandMergeIn, db: Session = Depends(get_db)):
    """«Объединить с…»: the brand's products and promotions go to `into_id`, which keeps its own
    logo, description and «Топ» (taking this brand's where its own is empty), and this brand is
    deleted. Refused while both have a product of the same name and type (the importer would no
    longer know which is which): the answer lists them."""
    if brand_id == data.into_id:
        raise HTTPException(422, "Нельзя объединить бренд с самим собой")
    # Both rows locked in id order: two merges the other way round can't deadlock.
    found = {
        b.id: b
        for b in db.scalars(
            select(Brand)
            .where(Brand.id.in_((brand_id, data.into_id)))
            .order_by(Brand.id)
            .with_for_update()
        )
    }
    source, target = found.get(brand_id), found.get(data.into_id)
    if source is None or target is None:
        raise HTTPException(404, "Бренд не найден")
    theirs = {
        product_key("", n, t)[1:]
        for n, t in db.execute(
            select(Product.name, Product.type).where(Product.brand_id == target.id)
        )
    }
    clashes = [
        f"{n}{f' {t}' if t else ''}"
        for n, t in db.execute(
            select(Product.name, Product.type)
            .where(Product.brand_id == source.id)
            .order_by(Product.name)
        )
        if product_key("", n, t)[1:] in theirs
    ]
    if clashes:
        more = f" и ещё {len(clashes) - 10}" if len(clashes) > 10 else ""
        shown = ", ".join(clashes[:10]) + more
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"У «{target.name}» уже есть такие товары: {shown}. Объедините или переименуйте их, "
            "потом объединяйте бренды",
        )
    db.execute(update(Product).where(Product.brand_id == source.id).values(brand_id=target.id))
    promotion_ids = db.scalars(
        select(promotion_brands.c.promotion_id).where(promotion_brands.c.brand_id == source.id)
    ).all()
    if promotion_ids:
        db.execute(
            insert(promotion_brands)
            .values([{"promotion_id": p, "brand_id": target.id} for p in promotion_ids])
            .on_conflict_do_nothing()
        )
        db.execute(delete(promotion_brands).where(promotion_brands.c.brand_id == source.id))
    if not target.logo_url:
        target.logo_url = source.logo_url
    if not (target.description or "").strip():
        target.description = source.description
    target.is_top = target.is_top or source.is_top
    db.delete(source)
    db.commit()
    count = db.scalar(select(func.count(Product.id)).where(Product.brand_id == target.id)) or 0
    return BrandOut.of(target, count)


# ---------- Products ----------


def _with_reasons(db: Session, products):
    """Each product's `not_sold_reason` (null when customers can buy it)."""
    show = decants.shown(db)
    for p in products:
        p.not_sold_reason = decants.not_sold_reason(p, show)
    return products


def _brand_held(db: Session, brand_id: int) -> bool:
    """Whether the brand exists, holding it (FOR KEY SHARE) until the commit: a merge of it
    (FOR UPDATE, then delete) waits for this product's write, or this one finds it gone (422),
    never a foreign-key error."""
    return (
        db.scalar(select(Brand.id).where(Brand.id == brand_id).with_for_update(key_share=True))
        is not None
    )


def _load_product(db: Session, product_id: int) -> Product:
    product = db.scalar(
        select(Product)
        .where(Product.id == product_id)
        .execution_options(populate_existing=True)
        .options(
            joinedload(Product.brand),
            joinedload(Product.catalog_category),
            selectinload(Product.variants).selectinload(ProductVariant.barcodes),
        )
    )
    if product is None:
        raise HTTPException(404, "Товар не найден")
    return _with_reasons(db, [product])[0]


class PriceCheck(StrEnum):
    # A price under the cost: the shop loses on every sale.
    below_cost = "below_cost"
    # The markup is MARKUP_DRIFT points under the one the volume remembers: the cost went up
    # (a receipt's average) and the price didn't; or a price was lowered by hand.
    markup_down = "markup_down"
    # And over it: the cost went down, the price stayed (prices never go down by themselves).
    markup_up = "markup_up"


MARKUP_DRIFT = Decimal(5)


def _price_check(check: PriceCheck):
    """A volume on sale whose prices fail the check."""
    v = ProductVariant
    cost = v.cost_price
    levels = [
        (v.retail_price, v.retail_markup),
        (v.wholesale_price, v.wholesale_markup),
        (v.bulk_price, v.bulk_markup),
    ]
    if check == PriceCheck.below_cost:
        failing = or_(*(price < cost for price, _ in levels))
    else:
        drifted = []
        for price, markup in levels:
            actual = (price / cost - 1) * 100
            off = (
                actual < markup - MARKUP_DRIFT
                if check == PriceCheck.markup_down
                else actual > markup + MARKUP_DRIFT
            )
            drifted.append(and_(price.is_not(None), markup.is_not(None), off))
        failing = or_(*drifted)
    return Product.variants.any(and_(v.is_active, cost > 0, failing))


@dataclass
class ProductFilters:
    conds: list[Any]
    no_barcode: bool


def product_filters(
    q: str | None = Query(default=None, max_length=200),
    brand_id: int | None = None,
    is_active: bool | None = None,
    no_variants: bool = False,
    backordered: bool = False,
    is_new: bool = False,
    no_photo: bool = False,
    no_barcode: bool = False,
    price_check: PriceCheck | None = None,
    # Volumes by what is left: «few» 1–5 (the shop's «мало»), «out» none, «minus» owed to
    # customers (the same as backordered), «in» some in stock (what «Склад по себестоимости»
    # counts).
    stock_state: Literal["few", "out", "minus", "in"] | None = None,
    # In stock but without a cost: the margin of their sales is unknown.
    no_cost: bool = False,
    # A node of the catalog tree with everything under it; 0: products not placed yet.
    category_id: int | None = None,
    # Switched on for the site, yet customers can't buy it: no volume they see at a price.
    not_sold: bool = False,
    gender: Gender | None = None,
    # The concentration as typed: EDP, EDT… (case ignored).
    type_: str | None = Query(default=None, alias="type", max_length=32),
    db: Session = Depends(get_db),
) -> ProductFilters:
    """The filters of the products list, shared by the list and its Excel export."""
    conds: list[Any] = []
    if category_id == 0:
        conds.append(Product.category_id.is_(None))
    elif category_id is not None:
        conds.append(Product.category_id.in_(categories.load_tree(db).subtree_ids(category_id)))
    if q and q.strip():
        # A name, or a volume's article or barcode (scanned or typed, UPC-A or EAN-13).
        code = q.strip()
        conds.append(
            or_(
                product_name_match(q),
                Product.variants.any(
                    or_(
                        func.lower(ProductVariant.sku) == code.lower(),
                        ProductVariant.barcodes.any(
                            VariantBarcode.code.in_(barcodes.candidates(barcodes.normalize(code)))
                        ),
                    )
                ),
            )
        )
    if brand_id is not None:
        conds.append(Product.brand_id == brand_id)
    if is_active is not None:
        conds.append(Product.is_active == is_active)
    if no_variants:
        # Not counting the empty decants every new perfume gets.
        conds.append(decants.no_volumes())
    if backordered:
        # Customers ordered more than the shop has: these must be bought from a supplier.
        conds.append(Product.variants.any(ProductVariant.stock < 0))
    if is_new:
        conds.append(Product.new_at.is_not(None))
    if no_photo:
        # The shop shows the product's photo, else a bottle's (see the catalog): neither is set.
        # A decant's picture (the atomizers) is not a photo of the product.
        conds.append(func.coalesce(Product.image_url, "") == "")
        conds.append(
            ~Product.variants.any(
                (func.coalesce(ProductVariant.photo_url, "") != "") & ~ProductVariant.is_decant
            )
        )
    if no_barcode:
        # A volume nothing scans to yet: the barcode goes in at the next receipt.
        conds.append(Product.variants.any(~ProductVariant.barcodes.any()))
    if price_check is not None:
        conds.append(_price_check(price_check))
    active = ProductVariant.is_active
    if stock_state == "few":
        conds.append(
            Product.variants.any(active & ProductVariant.stock.between(1, availability.LOW_STOCK))
        )
    elif stock_state == "out":
        conds.append(Product.variants.any(active & (ProductVariant.stock == 0)))
    elif stock_state == "minus":
        conds.append(Product.variants.any(ProductVariant.stock < 0))
    elif stock_state == "in":
        conds.append(Product.variants.any(ProductVariant.stock > 0))
    if no_cost:
        conds.append(
            Product.variants.any(
                active & (ProductVariant.stock > 0) & ProductVariant.cost_price.is_(None)
            )
        )
    if not_sold:
        conds.append(decants.not_on_sale(db))
    if gender is not None:
        conds.append(Product.gender == gender)
    if type_ and type_.strip():
        conds.append(func.lower(Product.type) == type_.strip().lower())
    return ProductFilters(conds=conds, no_barcode=no_barcode)


ProductSort = Literal["new", "updated", "stock_asc", "stock_desc", "price_asc", "price_desc"]


def _order(sort: ProductSort | None) -> list[Any]:
    """The list's order; without `sort` (older apps) by brand and name."""
    by_name = [Brand.name, Product.name, Product.id]
    if sort == "new":
        return [Product.created_at.desc(), Product.id.desc()]
    if sort == "updated":
        # The card or any of its volumes (a price, the stock, «На сайте», a new tester).
        latest = (
            select(func.max(ProductVariant.updated_at))
            .where(ProductVariant.product_id == Product.id)
            .scalar_subquery()
        )
        changed = func.greatest(Product.updated_at, func.coalesce(latest, Product.updated_at))
        return [changed.desc(), Product.id.desc()]
    if sort in ("stock_asc", "stock_desc"):
        stock = (
            select(func.coalesce(func.sum(ProductVariant.stock), 0))
            .where(ProductVariant.product_id == Product.id)
            .scalar_subquery()
        )
        return [stock.asc() if sort == "stock_asc" else stock.desc(), *by_name]
    if sort in ("price_asc", "price_desc"):
        # The cheapest priced bottle (or tester); products with none come last either way.
        price = (
            select(func.min(ProductVariant.retail_price))
            .where(
                ProductVariant.product_id == Product.id,
                ~ProductVariant.is_decant,
                ProductVariant.retail_price > 0,
            )
            .scalar_subquery()
        )
        key = price.asc() if sort == "price_asc" else price.desc()
        return [key.nulls_last(), *by_name]
    return by_name


@router.get("/products", response_model=Page[AdminProductOut])
def list_products(
    filters: ProductFilters = Depends(product_filters),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    sort: ProductSort | None = None,
    db: Session = Depends(get_db),
):
    base = select(Product).join(Brand, Brand.id == Product.brand_id).where(*filters.conds)
    total = db.scalar(select(func.count()).select_from(base.subquery())) or 0
    items = db.scalars(
        base.options(
            joinedload(Product.brand),
            joinedload(Product.catalog_category),
            selectinload(Product.variants).selectinload(ProductVariant.barcodes),
        )
        .order_by(*_order(sort))
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return Page(items=_with_reasons(db, items), total=total, page=page, page_size=page_size)


@router.post("/products/bulk", response_model=ProductsBulkOut)
def bulk_products(data: ProductsBulkIn, db: Session = Depends(get_db)):
    """One change to the chosen products, in one transaction: show or hide them, move them to a
    section, set «Для кого» or «Выбор Kyko». Showing is the same as ticking «Показывать на
    сайте» in each card; the answer counts those customers still can't buy."""
    ids = sorted(set(data.ids))
    db.execute(select(Product.id).where(Product.id.in_(ids)).order_by(Product.id).with_for_update())
    products = (
        db.scalars(
            select(Product)
            .where(Product.id.in_(ids))
            .options(selectinload(Product.variants))
            .order_by(Product.id)
        )
        .unique()
        .all()
    )
    missing = set(ids) - {p.id for p in products}
    if missing:
        raise HTTPException(404, f"Товары не найдены: {', '.join(map(str, sorted(missing)))}")
    action, value = data.action, data.value
    if action == ProductsBulkAction.category:
        if isinstance(value, bool) or not str(value or "").isdigit():
            raise HTTPException(422, "Выберите раздел")
        if db.get(Category, int(value)) is None:
            raise HTTPException(422, "Раздел не найден")
        value = int(value)
    elif action == ProductsBulkAction.gender:
        if value is not None:
            try:
                value = Gender(value)
            except ValueError as e:
                raise HTTPException(422, "Неизвестный пол") from e
    elif action == ProductsBulkAction.is_new and not isinstance(value, bool):
        raise HTTPException(422, "Укажите, включить или выключить «Выбор Kyko»")
    updated = 0
    for p in products:
        if action in (ProductsBulkAction.show, ProductsBulkAction.hide):
            new = action == ProductsBulkAction.show
            updated += p.is_active != new
            p.is_active = new
        elif action == ProductsBulkAction.category:
            updated += p.category_id != value
            p.category_id = value
        elif action == ProductsBulkAction.gender:
            updated += p.gender != value
            p.gender = value
        else:
            updated += p.is_new != value
            _mark_new(p, value)
    not_sold = 0
    if action == ProductsBulkAction.show:
        show = decants.shown(db)
        not_sold = sum(decants.not_sold_reason(p, show) is not None for p in products)
    db.commit()
    return ProductsBulkOut(updated=updated, not_sold=not_sold)


def _bulk_row(plan: decant_prices.Plan) -> DecantBulkRow:
    p = plan.product
    return DecantBulkRow(
        product_id=p.id,
        brand=p.brand.name,
        name=p.name,
        bottle_ml=plan.bottle.volume_ml if plan.bottle else None,
        bottle_price=plan.bottle.retail_price if plan.bottle else None,
        per_ml=plan.per_ml,
        decants=[
            DecantBulkPrice(
                variant_id=v.id,
                volume_ml=v.volume_ml,
                current=v.retail_price,
                price=plan.prices.get(v.id),
                is_active=v.is_active,
            )
            for v in decant_prices.decants_of(p)
        ],
        problem=plan.problem,
    )


@router.post("/products/decant-prices", response_model=DecantBulkOut)
def bulk_decant_prices(
    data: DecantBulkIn, db: Session = Depends(get_db), admin: User = Depends(require_admin)
):
    """«Цены распивов» for many perfumes: each product's decants priced from its largest priced
    bottle (retail ÷ ml × multiplier, rounded up). Checks by default (`dry_run`); with
    `dry_run=false` sets the chosen products' prices (and ticks them «На сайте» with `show`) in
    one transaction. Products without a priced bottle are listed and left alone."""
    stmt = (
        select(Product)
        .join(Brand, Brand.id == Product.brand_id)
        .where(Product.variants.any(ProductVariant.is_decant))
        .options(
            joinedload(Product.brand),
            joinedload(Product.catalog_category),
            selectinload(Product.variants),
        )
        .order_by(Brand.name, Product.name, Product.id)
    )
    if data.product_ids is not None:
        stmt = stmt.where(Product.id.in_(data.product_ids))
    else:
        if data.brand_id is not None:
            stmt = stmt.where(Product.brand_id == data.brand_id)
        if data.category_id == 0:
            stmt = stmt.where(Product.category_id.is_(None))
        elif data.category_id is not None:
            subtree = categories.load_tree(db).subtree_ids(data.category_id)
            stmt = stmt.where(Product.category_id.in_(subtree))
        if data.only_empty:
            stmt = stmt.where(
                ~Product.variants.any(ProductVariant.is_decant & (ProductVariant.retail_price > 0))
            )
    if not data.dry_run:
        # The decants of the chosen products, locked before they are read for the plan.
        db.execute(
            select(ProductVariant.id)
            .where(ProductVariant.product_id.in_(stmt.with_only_columns(Product.id).order_by(None)))
            .order_by(ProductVariant.id)
            .with_for_update()
        )
    products = db.scalars(stmt).unique().all()
    plans = [decant_prices.plan_by_multiplier(p, data.multiplier) for p in products]
    ready = [plan for plan in plans if plan.problem is None]
    changed = 0
    if not data.dry_run:
        price_history.label(db, "Цены распивов", admin)
        for plan in ready:
            changed += decant_prices.apply(plan.product, plan.prices, data.show)
        db.commit()
    return DecantBulkOut(
        dry_run=data.dry_run,
        rows=[_bulk_row(plan) for plan in plans],
        ready=len(ready),
        changed=changed,
        show_decants=decants.shown(db),
    )


@router.get("/products/export")
def export_products(
    filters: ProductFilters = Depends(product_filters), db: Session = Depends(get_db)
):
    """The listed products in the import format; «Без штрихкода» keeps the volumes without one."""
    return Response(
        content=build_export(db, filters.conds, only_without_barcode=filters.no_barcode),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="catalog.xlsx"'},
    )


@router.get("/products/field-values", response_model=FieldValuesOut)
def field_values(db: Session = Depends(get_db)):
    """The olfactory groups and longevities the catalog already has, the commonest first, for
    the product form's suggestions (one spelling instead of «Древесные» and «древесный»)."""

    def values(col) -> list[FieldValue]:
        # Trimmed, so «Цветочные » counts as «Цветочные»; perfumes only (the fields are theirs).
        name = func.trim(col)
        n = func.count(Product.id)
        rows = db.execute(
            select(name, n)
            .where(col.is_not(None), name != "", categories.is_perfume())
            .group_by(name)
            .order_by(n.desc(), name)
        ).all()
        return [FieldValue(name=value, count=count) for value, count in rows]

    return FieldValuesOut(groups=values(Product.category), longevity=values(Product.longevity))


@router.get("/products/{product_id}", response_model=AdminProductOut)
def get_product(product_id: int, db: Session = Depends(get_db)):
    return _load_product(db, product_id)


@router.post("/products", response_model=AdminProductOut, status_code=status.HTTP_201_CREATED)
def create_product(
    data: ProductIn,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    if not _brand_held(db, data.brand_id):
        raise HTTPException(422, "Бренд не найден")
    if data.category_id is None:
        # Apps from before the catalog tree send no category: their products are perfumes.
        default = categories.default_perfume_section(db)
        data.category_id = default.id if default else None
    elif db.get(Category, data.category_id) is None:
        raise HTTPException(422, "Раздел не найден")
    kind = _kind(db, data.category_id)
    keys = [(v.volume_ml, v.option.lower(), v.is_tester, v.is_decant) for v in data.variants]
    if len(keys) != len(set(keys)):
        raise HTTPException(422, "Варианты не должны повторяться")
    for v in data.variants:
        _check_kind(kind, v.volume_ml, v.option, v.is_tester, v.is_decant)
        _check_shown_price(v.is_decant, v.is_active, v.retail_price, v.is_tester, v.volume_ml)
    product = Product(**data.model_dump(exclude={"variants", "is_new"}))
    _mark_new(product, data.is_new)
    for v in data.variants:
        variant = ProductVariant(**v.model_dump(exclude={"stock"}), stock=0)
        markups.remember(variant)
        product.variants.append(variant)
        set_stock(db, variant, v.stock, StockReason.manual, user=admin, note="Начальный остаток")
    # A new perfume gets its 3 / 5 / 10 ml decants at once, hidden and unpriced.
    decants.add_missing_to_new(product, kind)
    db.add(product)
    _commit(db, "Конфликт данных: проверьте уникальность артикулов (SKU)")
    # Its decants show its own bottle beside the atomizers, drawn after the response.
    background.add_task(decant_composite.refresh_in_background, product.id)
    return _load_product(db, product.id)


@router.patch("/products/{product_id}", response_model=AdminProductOut)
def update_product(
    product_id: int,
    data: ProductUpdate,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
):
    product = _load_product(db, product_id)
    changes = data.model_dump(exclude_unset=True)
    if "brand_id" in changes and not _brand_held(db, changes["brand_id"]):
        raise HTTPException(422, "Бренд не найден")
    if "category_id" in changes:
        if changes["category_id"] is None:
            changes.pop("category_id")  # a product stays placed
        elif db.get(Category, changes["category_id"]) is None:
            raise HTTPException(422, "Раздел не найден")
    if "is_new" in changes:
        _mark_new(product, changes.pop("is_new"))
    new_photo = "image_url" in changes and changes["image_url"] != product.image_url
    for k, v in changes.items():
        setattr(product, k, v)
    db.commit()
    if new_photo:  # the decants' pictures show the bottle of the new photo
        background.add_task(decant_composite.refresh_in_background, product_id)
    return _load_product(db, product_id)


def _mark_new(product: Product, is_new: bool | None) -> None:
    """Marking keeps the first date: the home page shows the latest marked first."""
    if is_new and product.new_at is None:
        product.new_at = datetime.now(UTC)
    elif is_new is False:
        product.new_at = None


# Both clients label the switch «Показывать на сайте» (a checkbox on the site, a switch in the app).
HIDE_PRODUCT = "Отключите «Показывать на сайте», чтобы скрыть товар: история сохранится."
HIDE_VARIANT = "Отключите у него «Показывать на сайте», чтобы скрыть его: история сохранится."


def _locked_variants(db: Session, **where) -> list[ProductVariant]:
    return list(
        db.scalars(
            select(ProductVariant)
            .filter_by(**where)
            .order_by(ProductVariant.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )


@router.delete("/products/{product_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_product(product_id: int, db: Session = Depends(get_db)):
    """Only a product none of whose volumes has stock or history (`stock.variant_history`):
    deleting would erase the stock journal and cut the orders' and documents' links (409
    instead). Price history and supplier links go with it."""
    # The product row first (a volume added meanwhile waits for it, then finds no product),
    # then its volumes, the order create_variant takes them in.
    product = db.get(Product, product_id, with_for_update=True, populate_existing=True)
    if product is None:
        raise HTTPException(404, "Товар не найден")
    variants = _locked_variants(db, product_id=product_id)
    history = variant_history(db, variants)
    used = [v for v in variants if history[v.id]]
    if used:
        names = "; ".join(
            f"{volume_label(v.volume_ml, v.is_tester, v.option, v.is_decant) or 'вариант'}: "
            + ", ".join(history[v.id])
            for v in used[:5]
        )
        more = f" и ещё {len(used) - 5}" if len(used) > 5 else ""
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Товар нельзя удалить: у него есть история ({names}{more}). {HIDE_PRODUCT}",
        )
    db.delete(product)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- Variants ----------

VARIANT_CONFLICT = "Такой вариант у товара уже есть, или артикул (SKU) занят"
# Set by hand, these make the volume remember its markups (services/markups.py).
PRICE_FIELDS = ("retail_price", "wholesale_price", "bulk_price", "cost_price")


def _kind(db: Session, category_id: int | None) -> CategoryKind:
    node = db.get(Category, category_id) if category_id is not None else None
    return node.kind if node is not None else CategoryKind.perfume


def _check_kind(
    kind: CategoryKind,
    volume_ml: int | None,
    option: str,
    is_tester: bool,
    is_decant: bool = False,
) -> None:
    try:
        categories.check_variant(kind, volume_ml, option, is_tester, is_decant)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


def _check_shown_price(
    is_decant: bool, is_active: bool, retail_price, is_tester: bool = False, volume=None
) -> None:
    """A volume is shown only with a price: a free one would be sold for nothing (customers
    never see one at 0 ₸ either, `decants.customer_visible`)."""
    if is_active and not retail_price:
        what = (
            "распив"
            if is_decant
            else "тестер"
            if is_tester
            else "объём"
            if volume is not None
            else "вариант"
        )
        raise HTTPException(422, f"Чтобы показывать {what} на сайте, задайте его цену")


def _check_unique_volume(
    db: Session,
    product_id: int,
    volume_ml: int | None,
    option: str,
    is_tester: bool,
    is_decant: bool = False,
    variant_id: int | None = None,
) -> None:
    """A product has one variant per volume and option, and one tester and decant of each."""
    same = select(ProductVariant.id).where(
        ProductVariant.product_id == product_id,
        ProductVariant.volume_ml.is_not_distinct_from(volume_ml),
        func.lower(ProductVariant.option) == option.lower(),
        ProductVariant.is_tester == is_tester,
        ProductVariant.is_decant == is_decant,
    )
    if variant_id is not None:
        same = same.where(ProductVariant.id != variant_id)
    if db.scalar(same.limit(1)) is not None:
        what = (
            volume_label(volume_ml, is_tester, option, is_decant) or "вариант без объёма и названия"
        )
        raise HTTPException(status.HTTP_409_CONFLICT, f"У товара уже есть {what}")


def _check_free_sku(db: Session, sku: str | None, variant_id: int | None = None) -> None:
    """An article is one volume's: say whose it is instead of a bare «conflict»."""
    if not sku:
        return
    stmt = (
        select(ProductVariant)
        .where(ProductVariant.sku == sku)
        .options(joinedload(ProductVariant.product).joinedload(Product.brand))
    )
    if variant_id is not None:
        stmt = stmt.where(ProductVariant.id != variant_id)
    owner = db.scalars(stmt.limit(1)).first()
    if owner is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Артикул {sku} уже у «{owner.label}»",
        )


@router.post(
    "/products/{product_id}/variants",
    response_model=AdminVariantOut,
    status_code=status.HTTP_201_CREATED,
)
def create_variant(
    product_id: int,
    data: VariantIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    product = db.get(Product, product_id)
    if product is None:
        raise HTTPException(404, "Товар не найден")
    _check_kind(
        _kind(db, product.category_id), data.volume_ml, data.option, data.is_tester, data.is_decant
    )
    _check_unique_volume(
        db, product_id, data.volume_ml, data.option, data.is_tester, data.is_decant
    )
    _check_shown_price(
        data.is_decant, data.is_active, data.retail_price, data.is_tester, data.volume_ml
    )
    _check_free_sku(db, data.sku)
    variant = ProductVariant(product_id=product_id, **data.model_dump(exclude={"stock"}), stock=0)
    markups.remember(variant)
    db.add(variant)
    set_stock(db, variant, data.stock, StockReason.manual, user=admin, note="Начальный остаток")
    _commit(db, VARIANT_CONFLICT)
    return variant


@router.patch("/variants/{variant_id}", response_model=AdminVariantOut)
def update_variant(
    variant_id: int,
    data: VariantUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    variant = db.get(ProductVariant, variant_id, with_for_update=True)
    if variant is None:
        raise HTTPException(404, "Вариант не найден")
    changes = data.model_dump(exclude_unset=True)
    # An explicit null volume takes it away; a null option or tester is no change.
    for required in ("option", "is_tester", "is_decant"):
        if required in changes and changes[required] is None:
            del changes[required]
    if changes.get("retail_price", variant.retail_price) is None:
        raise HTTPException(422, "Розничная цена обязательна")
    try:
        check_price_order(
            changes.get("retail_price", variant.retail_price),
            changes.get("wholesale_price", variant.wholesale_price),
            changes.get("bulk_price", variant.bulk_price),
        )
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    # Refused only when the edit itself shows the volume or sets its price: both clients send
    # the whole row, so an old row already shown at 0 ₸ can still get its stock, barcode or SKU
    # fixed (customers don't see it, `decants.customer_visible`; the till refuses it).
    if any(
        k in changes and changes[k] != getattr(variant, k) for k in ("is_active", "retail_price")
    ):
        _check_shown_price(
            changes.get("is_decant", variant.is_decant) or False,
            changes.get("is_active", variant.is_active),
            changes.get("retail_price", variant.retail_price),
            changes.get("is_tester", variant.is_tester),
            changes.get("volume_ml", variant.volume_ml),
        )
    if {"volume_ml", "option", "is_tester", "is_decant"} & changes.keys():
        volume = changes.get("volume_ml", variant.volume_ml)
        option = changes.get("option", variant.option)
        tester = changes.get("is_tester", variant.is_tester)
        decant = changes.get("is_decant", variant.is_decant)
        product = db.get(Product, variant.product_id)
        _check_kind(_kind(db, product.category_id), volume, option, tester, decant)
        _check_unique_volume(db, variant.product_id, volume, option, tester, decant, variant.id)
    if changes.get("sku"):
        _check_free_sku(db, changes["sku"], variant.id)
    stock_note = changes.pop("stock_note", None)
    new_stock = changes.pop("stock", None)
    expected = changes.pop("stock_expected", None)
    if new_stock is not None and new_stock != variant.stock:
        if expected is not None and expected != variant.stock:
            raise HTTPException(
                409,
                f"Остаток изменился, пока карточка была открыта: сейчас {variant.stock} шт. "
                "Обновите страницу и впишите остаток заново.",
            )
        if new_stock < 0:
            raise HTTPException(422, "Остаток можно задать только от 0 и выше")
        set_stock(db, variant, new_stock, StockReason.manual, user=admin, note=stock_note)
    repriced = any(changes.get(k, getattr(variant, k)) != getattr(variant, k) for k in PRICE_FIELDS)
    price_history.label(db, "Админка", admin)
    for k, v in changes.items():
        setattr(variant, k, v)
    if repriced:
        markups.remember(variant)
    _commit(db, VARIANT_CONFLICT)
    db.refresh(variant)
    return variant


@router.delete("/variants/{variant_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_variant(variant_id: int, db: Session = Depends(get_db)):
    """Only a volume with no stock and no history (see variant_history), else 409."""
    variant = next(iter(_locked_variants(db, id=variant_id)), None)
    if variant is None:
        raise HTTPException(404, "Вариант не найден")
    history = variant_history(db, [variant])[variant.id]
    if history:
        what = volume_label(variant.volume_ml, variant.is_tester, variant.option, variant.is_decant)
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"«{what or 'Вариант'}» нельзя удалить: у него есть {', '.join(history)}. "
            + HIDE_VARIANT,
        )
    db.delete(variant)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/products/{product_id}/price-history", response_model=list[PriceChangeOut])
def price_history_of(
    product_id: int,
    limit: int = Query(default=200, ge=1, le=1000),
    db: Session = Depends(get_db),
):
    """Latest changes of the costs and prices of all volumes of a product."""
    if db.get(Product, product_id) is None:
        raise HTTPException(404, "Товар не найден")
    rows = db.execute(
        select(PriceChange, ProductVariant, User.email)
        .join(ProductVariant, ProductVariant.id == PriceChange.variant_id)
        .outerjoin(User, User.id == PriceChange.user_id)
        .where(ProductVariant.product_id == product_id)
        .order_by(PriceChange.created_at.desc(), PriceChange.id.desc())
        .limit(limit)
    ).all()
    return [
        PriceChangeOut(
            id=c.id,
            variant_id=c.variant_id,
            volume_ml=v.volume_ml,
            option=v.option,
            is_tester=v.is_tester,
            is_decant=v.is_decant,
            field=c.field,
            old_value=c.old_value,
            new_value=c.new_value,
            source=c.source,
            user_email=email,
            created_at=c.created_at,
        )
        for c, v, email in rows
    ]


@router.post("/products/{product_id}/decant-prices", response_model=DecantPricesOut)
def set_decant_prices(
    product_id: int,
    data: DecantPricesIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """«Цены распивов» of one product: its decants' retail prices from «₸ за мл», from a multiplier
    of the largest priced bottle's price per ml, or given by size; with `show` they are ticked «На
    сайте» too. One transaction, labelled «Цены распивов» in the price history."""
    db.execute(
        select(ProductVariant.id)
        .where(ProductVariant.product_id == product_id)
        .order_by(ProductVariant.id)
        .with_for_update()
    )
    product = _load_product(db, product_id)
    decant_list = decant_prices.decants_of(product)
    if not decant_list:
        raise HTTPException(422, "У товара нет распивов")
    if data.prices is not None:
        sizes = {v.volume_ml for v in decant_list}
        unknown = sorted(set(data.prices) - sizes)
        if unknown:
            raise HTTPException(
                422, f"У товара нет распива {', '.join(f'{ml} мл' for ml in unknown)}"
            )
        if any(price <= 0 for price in data.prices.values()):
            raise HTTPException(422, "Цена распива должна быть больше нуля")
        # Every decant of that size (two options of one ml are allowed) gets the price.
        prices = {v.id: data.prices[v.volume_ml] for v in decant_list if v.volume_ml in data.prices}
    else:
        per_ml = data.per_ml
        if per_ml is None:
            bottle = decant_prices.bottle_of(product)
            if bottle is None:
                raise HTTPException(
                    422,
                    "У товара нет флакона с ценой на сайте: укажите цену за мл или цены распивов",
                )
            per_ml = decant_prices.per_ml_of(bottle, data.multiplier)
        prices = {v.id: decant_prices.price_for(per_ml, v.volume_ml) for v in decant_list}
        bad = next((p for p in map(decant_prices.bad_price, prices.values()) if p), None)
        if bad:
            raise HTTPException(422, f"Не сохранено: {bad}")
    conflict = decant_prices.conflict(decant_list, prices)
    if conflict:
        raise HTTPException(422, f"Не сохранено: {conflict}")
    price_history.label(db, "Цены распивов", admin)
    changed = decant_prices.apply(product, prices, data.show)
    db.commit()
    return DecantPricesOut(
        product=_load_product(db, product_id), changed=changed, show_decants=decants.shown(db)
    )


@router.get("/products/{product_id}/stock-movements", response_model=list[StockMovementOut])
def stock_movements(
    product_id: int,
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """Latest stock changes of all volumes of a product."""
    if db.get(Product, product_id) is None:
        raise HTTPException(404, "Товар не найден")
    rows = db.scalars(
        select(StockMovement)
        .join(ProductVariant, ProductVariant.id == StockMovement.variant_id)
        .where(ProductVariant.product_id == product_id)
        .options(joinedload(StockMovement.variant), joinedload(StockMovement.user))
        .order_by(StockMovement.created_at.desc(), StockMovement.id.desc())
        .limit(limit)
    )
    return [
        StockMovementOut(
            id=m.id,
            variant_id=m.variant_id,
            volume_ml=m.variant.volume_ml,
            option=m.variant.option,
            is_tester=m.variant.is_tester,
            is_decant=m.variant.is_decant,
            delta=m.delta,
            stock_after=m.stock_after,
            reason=m.reason,
            order_id=m.order_id,
            receipt_id=m.receipt_id,
            count_id=m.count_id,
            user_email=m.user.email if m.user else None,
            note=m.note,
            created_at=m.created_at,
        )
        for m in rows
    ]
