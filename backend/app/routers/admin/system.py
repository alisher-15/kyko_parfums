import logging
import uuid
from decimal import Decimal
from typing import Literal
from zipfile import BadZipFile

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from openpyxl.utils.exceptions import InvalidFileException
from sqlalchemy import Date, and_, cast, func, select, true
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app import availability
from app.config import get_settings
from app.db import get_db
from app.deps import require_admin
from app.models import (
    Brand,
    DocumentStatus,
    Order,
    OrderChannel,
    OrderItem,
    OrderReturn,
    OrderReturnItem,
    OrderStatus,
    Product,
    ProductVariant,
    StockCount,
    StockReceipt,
    User,
    UserRole,
)
from app.schemas.admin import (
    ImportReport,
    PricingSettingsIO,
    PricingSettingsOut,
    PricingSettingsPatch,
    StatsOut,
    UploadOut,
)
from app.services import decants, storage
from app.services.images import NotAnImage, prepare_upload
from app.services.importer import build_export, build_template, import_catalog
from app.services.settings import get_pricing_settings

SPREADSHEET_LIMIT = 50 * 1024 * 1024
router = APIRouter()
log = logging.getLogger(__name__)

IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
LOW_STOCK = 3
IN_PROGRESS = (OrderStatus.new, OrderStatus.processing, OrderStatus.shipped)


# ---------- Pricing settings ----------


@router.get("/settings/pricing", response_model=PricingSettingsOut)
def get_pricing(db: Session = Depends(get_db)):
    return get_pricing_settings(db)


@router.put("/settings/pricing", response_model=PricingSettingsOut)
def update_pricing(data: PricingSettingsIO, db: Session = Depends(get_db)):
    s = get_pricing_settings(db)
    for k, v in data.model_dump(exclude_none=False).items():
        # Left out by an older client: the switch for decants stays as it is.
        if k == "show_decants" and v is None:
            continue
        setattr(s, k, v)
    db.commit()
    db.refresh(s)
    return s


@router.patch("/settings/pricing", response_model=PricingSettingsOut)
def patch_pricing(data: PricingSettingsPatch, db: Session = Depends(get_db)):
    s = get_pricing_settings(db)
    for k, v in data.model_dump(exclude_unset=True).items():
        setattr(s, k, v)
    db.commit()
    db.refresh(s)
    return s


# ---------- Uploads ----------


@router.post("/uploads", response_model=UploadOut, status_code=status.HTTP_201_CREATED)
async def upload_image(
    file: UploadFile = File(...),
    kind: Literal["product", "original"] = Query(default="product"),
):
    """Store a picture. kind=product (the default) turns a product photo into the shop format
    (white 600×600 square, see app/services/images.py); kind=original is for banners and logos,
    which are only made smaller."""
    settings = get_settings()
    if (file.content_type or "") not in IMAGE_TYPES:
        raise HTTPException(415, "Допустимы только изображения JPEG, PNG, WEBP или GIF")
    max_bytes = settings.max_upload_mb * 1024 * 1024
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(413, f"Файл больше {settings.max_upload_mb} МБ")
    try:
        # Pillow work is CPU-bound: keep it off the event loop.
        prepared = await run_in_threadpool(prepare_upload, data, kind)
    except NotAnImage as e:
        raise HTTPException(415, str(e)) from e

    key = f"products/{uuid.uuid4().hex}{prepared.ext}"
    try:
        url = await run_in_threadpool(storage.save, key, prepared.data, prepared.content_type)
    except Exception as e:  # network / credentials of the bucket
        log.exception("Upload to storage failed")
        raise HTTPException(502, "Не удалось сохранить фото в хранилище, попробуйте ещё раз") from e
    return UploadOut(url=url, normalized=prepared.normalized, note=prepared.note)


# ---------- Import ----------


@router.post("/import/catalog", response_model=ImportReport)
async def import_catalog_file(
    file: UploadFile = File(...),
    dry_run: bool = Query(default=False),
    sheet: str | None = Query(default=None),
    # Write the file's «Остаток» column. True by default, as installed apps expect; the admin
    # panel sends false unless the owner ticks «Записать остатки из файла».
    stock: bool = Query(default=True),
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    filename = file.filename or ""
    if not filename.lower().endswith((".xlsx", ".xlsm", ".csv")):
        raise HTTPException(415, "Поддерживаются файлы .xlsx и .csv")
    # One byte over the limit tells a big file from one that fits: a file cut at the limit would
    # import partly (a CSV's last price cut mid-number).
    content = await file.read(SPREADSHEET_LIMIT + 1)
    if len(content) > SPREADSHEET_LIMIT:
        raise HTTPException(413, "Файл больше 50 МБ: разбейте его на части")
    try:
        # Parsing + DB work is blocking: keep it off the event loop.
        return await run_in_threadpool(
            import_catalog,
            db,
            content,
            filename,
            sheet=sheet,
            dry_run=dry_run,
            user=admin,
            stock=stock,
        )
    except (ValueError, KeyError, BadZipFile, InvalidFileException) as e:
        db.rollback()
        raise HTTPException(422, str(e).strip("'\"")) from e


@router.get("/import/template")
def import_template():
    return Response(
        content=build_template(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="catalog_template.xlsx"'},
    )


@router.get("/import/export")
def export_catalog(db: Session = Depends(get_db)):
    """The whole catalog in the import format, to edit in Excel and import back."""
    return Response(
        content=build_export(db),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="catalog.xlsx"'},
    )


# ---------- Dashboard ----------


def shop_day(column):
    """The calendar day of a timestamp in the shop's time zone (settings.timezone)."""
    return cast(func.timezone(get_settings().timezone, column), Date)


def shop_today():
    return cast(func.timezone(get_settings().timezone, func.now()), Date)


@router.get("/stats", response_model=StatsOut)
def stats(
    # The money figures over today and the days before it (shop time zone); none = all time,
    # as installed apps ask.
    days: int | None = Query(default=None, ge=1, le=3650),
    db: Session = Depends(get_db),
):
    users_by_role = {r.value: 0 for r in UserRole}
    for role, cnt in db.execute(select(User.role, func.count()).group_by(User.role)):
        users_by_role[role.value] = cnt
    orders_by_status = {s.value: 0 for s in OrderStatus}
    for st, cnt in db.execute(select(Order.status, func.count()).group_by(Order.status)):
        orders_by_status[st.value] = cnt

    # Revenue is money taken: delivered orders (store sales are delivered at once) minus
    # returns. Orders placed but not handed over yet can still be cancelled or changed. With a
    # period, the orders placed in it and the returns of those orders.
    delivered = Order.status == OrderStatus.delivered
    in_period = shop_day(Order.created_at) > shop_today() - days if days is not None else true()
    sold = and_(delivered, in_period)
    revenue_by_channel = {c.value: Decimal(0) for c in OrderChannel}
    delivered_orders = 0
    for ch, cnt, total in db.execute(
        select(Order.channel, func.count(Order.id), func.sum(Order.total_amount))
        .where(sold)
        .group_by(Order.channel)
    ):
        revenue_by_channel[ch.value] += total or Decimal(0)
        delivered_orders += cnt
    refunds_total = Decimal(0)
    for ch, refunds in db.execute(
        select(Order.channel, func.sum(OrderReturn.refund_amount))
        .join(Order, Order.id == OrderReturn.order_id)
        .where(sold)
        .group_by(Order.channel)
    ):
        revenue_by_channel[ch.value] -= refunds or Decimal(0)
        refunds_total += refunds or Decimal(0)

    # Today in the shop: today's sales less what was brought back of those very sales; money
    # given back today for older sales is shown on its own (it is not today's selling).
    store = and_(delivered, Order.channel == OrderChannel.store)
    sold_today = shop_day(Order.created_at) == shop_today()
    store_today = db.execute(
        select(func.count(Order.id), func.coalesce(func.sum(Order.total_amount), 0)).where(
            store, sold_today
        )
    ).one()
    refunds_of_today, refunds_of_older = db.execute(
        select(
            func.coalesce(func.sum(OrderReturn.refund_amount).filter(sold_today), 0),
            func.coalesce(func.sum(OrderReturn.refund_amount).filter(~sold_today), 0),
        )
        .join(Order, Order.id == OrderReturn.order_id)
        .where(store, shop_day(OrderReturn.created_at) == shop_today())
    ).one()

    # Margin of sold units with a known cost: (price - cost) × (sold - returned).
    returned = (
        select(
            OrderReturnItem.order_item_id.label("item_id"),
            func.sum(OrderReturnItem.quantity).label("qty"),
        )
        .group_by(OrderReturnItem.order_item_id)
        .subquery()
    )
    kept = OrderItem.quantity - func.coalesce(returned.c.qty, 0)
    profit, costed_revenue = db.execute(
        select(
            func.coalesce(func.sum(kept * (OrderItem.price_applied - OrderItem.cost_price)), 0),
            func.coalesce(func.sum(kept * OrderItem.price_applied), 0),
        )
        .join(Order, Order.id == OrderItem.order_id)
        .outerjoin(returned, returned.c.item_id == OrderItem.id)
        .where(sold, OrderItem.cost_price.is_not(None))
    ).one()
    owed = -func.sum(ProductVariant.stock)
    variants_backordered, units_backordered = db.execute(
        select(func.count(ProductVariant.id), func.coalesce(owed, 0)).where(
            ProductVariant.stock < 0
        )
    ).one()
    pending_orders, pending_total = db.execute(
        select(func.count(Order.id), func.coalesce(func.sum(Order.total_amount), 0)).where(
            Order.status.in_(IN_PROGRESS)
        )
    ).one()
    in_stock = ProductVariant.stock > 0
    stock_value = db.scalar(
        select(func.coalesce(func.sum(ProductVariant.stock * ProductVariant.cost_price), 0)).where(
            in_stock, ProductVariant.cost_price.is_not(None)
        )
    )

    return StatsOut(
        gross_profit=profit,
        costed_revenue=costed_revenue,
        stock_value=stock_value,
        variants_without_cost=db.scalar(
            select(func.count(ProductVariant.id)).where(
                in_stock, ProductVariant.cost_price.is_(None)
            )
        )
        or 0,
        revenue_by_channel=revenue_by_channel,
        store_sales_today=store_today[0],
        # As installed apps read it: today's store sales less every store refund given today.
        store_revenue_today=store_today[1] - refunds_of_today - refunds_of_older,
        store_sales_net_today=store_today[1] - refunds_of_today,
        store_refunds_today_older=refunds_of_older,
        period_days=days,
        delivered_orders=delivered_orders,
        receipts_draft=db.scalar(
            select(func.count(StockReceipt.id)).where(StockReceipt.status == DocumentStatus.draft)
        )
        or 0,
        counts_draft=db.scalar(
            select(func.count(StockCount.id)).where(StockCount.status == DocumentStatus.draft)
        )
        or 0,
        variants_backordered=variants_backordered,
        units_backordered=units_backordered,
        pending_orders=pending_orders,
        pending_total=pending_total,
        users_by_role=users_by_role,
        wholesale_requests=db.scalar(
            select(func.count()).select_from(User).where(User.wholesale_requested)
        )
        or 0,
        orders_by_status=orders_by_status,
        revenue_total=sum(revenue_by_channel.values(), Decimal(0)),
        refunds_total=refunds_total,
        products_total=db.scalar(select(func.count(Product.id))) or 0,
        products_without_variants=db.scalar(
            select(func.count(Product.id)).where(decants.no_volumes())
        )
        or 0,
        variants_low_stock=db.scalar(
            select(func.count(ProductVariant.id)).where(
                ProductVariant.is_active, ProductVariant.stock <= LOW_STOCK
            )
        )
        or 0,
        brands_total=db.scalar(select(func.count(Brand.id))) or 0,
        variants_few=db.scalar(
            select(func.count(ProductVariant.id)).where(
                ProductVariant.is_active,
                ProductVariant.stock.between(1, availability.LOW_STOCK),
            )
        )
        or 0,
        products_not_sold=db.scalar(select(func.count(Product.id)).where(decants.not_on_sale(db)))
        or 0,
        variants_out=db.scalar(
            select(func.count(ProductVariant.id)).where(
                ProductVariant.is_active, ProductVariant.stock == 0
            )
        )
        or 0,
    )
