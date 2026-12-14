from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum

from pydantic import AwareDatetime, BaseModel, EmailStr, Field, field_validator, model_validator

from app.models import (
    CategoryKind,
    Gender,
    OrderChannel,
    OrderStatus,
    PaymentMethod,
    PriceField,
    PriceTier,
    PricingMode,
    StockReason,
    TakenVia,
    UserRole,
)
from app.schemas.auth import NewPassword, OptionalNewPassword, UserOut
from app.schemas.common import Money, MoneyIn, ORMModel
from app.schemas.orders import OrderItemOut, OrderOut

# ---------- Brands ----------


class BrandIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    logo_url: str | None = Field(default=None, max_length=1024)
    description: str | None = None
    # None: a top house by its name (app/top_brands.py).
    is_top: bool | None = None

    @field_validator("name")
    @classmethod
    def strip(cls, v: str) -> str:
        return v.strip()


class BrandUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    logo_url: str | None = Field(default=None, max_length=1024)
    description: str | None = None
    is_top: bool | None = None


# ---------- Variants ----------


def _zero_volume_is_none(v):
    """Builds before the product kinds (1.0.0) send an empty volume as 0: that means no volume."""
    return None if v == 0 else v


def _blank_to_none(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def check_price_order(retail, wholesale, bulk) -> None:
    if wholesale is not None and retail is not None and wholesale > retail:
        raise ValueError("Оптовая цена не может быть выше розничной")
    if bulk is not None and wholesale is not None and bulk > wholesale:
        raise ValueError("Цена крупного опта не может быть выше оптовой")
    if bulk is not None and retail is not None and bulk > retail:
        raise ValueError("Цена крупного опта не может быть выше розничной")


def _clean_option(v):
    return " ".join(v.split()) if isinstance(v, str) else v


class VariantIn(BaseModel):
    # None: no volume (cosmetics, accessories); perfumes need one (categories.check_variant).
    volume_ml: int | None = Field(default=None, gt=0, le=100_000)
    # A colour, a size, a shade: «Чёрная», «Большая», «02».
    option: str = Field(default="", max_length=64)
    is_tester: bool = False
    is_decant: bool = False
    sku: str | None = Field(default=None, max_length=64)
    stock: int = Field(default=0, ge=0)
    retail_price: MoneyIn
    wholesale_price: MoneyIn | None = None
    bulk_price: MoneyIn | None = None
    # Average purchase cost; normally kept up to date by stock receipts.
    cost_price: MoneyIn | None = None
    photo_url: str | None = Field(default=None, max_length=1024)
    is_active: bool = True

    _sku = field_validator("sku", "photo_url", mode="before")(_blank_to_none)
    _option = field_validator("option", mode="before")(_clean_option)
    _volume = field_validator("volume_ml", mode="before")(_zero_volume_is_none)

    @model_validator(mode="after")
    def prices(self):
        check_price_order(self.retail_price, self.wholesale_price, self.bulk_price)
        return self


class VariantUpdate(BaseModel):
    # An explicit null takes the volume away (not for perfumes); left out: unchanged.
    volume_ml: int | None = Field(default=None, gt=0, le=100_000)
    option: str | None = Field(default=None, max_length=64)
    is_tester: bool | None = None
    is_decant: bool | None = None
    sku: str | None = Field(default=None, max_length=64)
    # Absolute stock. Sending the volume's current stock changes nothing, even below zero (what
    # customers are owed), so older apps that always send it can still save a backordered volume.
    stock: int | None = Field(default=None, ge=-1_000_000, le=1_000_000)
    # The stock the form was opened with: when it differs from the stock now (an order came in
    # meanwhile), the edit is refused with 409 instead of overwriting the order's deduction.
    stock_expected: int | None = None
    # Why the stock changed ("приход от поставщика", "пересчёт") — saved in the stock journal.
    stock_note: str | None = Field(default=None, max_length=255)
    retail_price: MoneyIn | None = None
    wholesale_price: MoneyIn | None = None
    bulk_price: MoneyIn | None = None
    cost_price: MoneyIn | None = None
    photo_url: str | None = Field(default=None, max_length=1024)
    is_active: bool | None = None

    _sku = field_validator("sku", "photo_url", mode="before")(_blank_to_none)
    _option = field_validator("option", mode="before")(_clean_option)
    _volume = field_validator("volume_ml", mode="before")(_zero_volume_is_none)


class AdminVariantOut(ORMModel):
    id: int
    product_id: int
    volume_ml: int | None
    option: str = ""
    is_tester: bool
    is_decant: bool = False
    sku: str | None
    stock: int
    retail_price: Money
    wholesale_price: Money | None
    bulk_price: Money | None
    cost_price: Money | None = None
    # Markups on the cost remembered from the prices set by hand, percent (services/markups.py).
    retail_markup: float | None = None
    wholesale_markup: float | None = None
    bulk_markup: float | None = None
    barcodes: list[str] = []
    photo_url: str | None
    is_active: bool

    @field_validator("barcodes", mode="before")
    @classmethod
    def barcode_codes(cls, v):
        return [getattr(b, "code", b) for b in v or []]


# ---------- Products ----------


class ProductIn(BaseModel):
    brand_id: int
    # The node of the catalog tree; left out: the first perfume section («Парфюмерия»).
    category_id: int | None = None
    name: str = Field(min_length=1, max_length=255)
    type: str | None = Field(default=None, max_length=32)
    category: str | None = Field(default=None, max_length=128)
    gender: Gender | None = None
    longevity: str | None = Field(default=None, max_length=64)
    top_notes: str | None = None
    mid_notes: str | None = None
    base_notes: str | None = None
    description: str | None = None
    # Other names customers search by: "соваж", "баккара".
    search_names: str | None = Field(default=None, max_length=1000)
    image_url: str | None = Field(default=None, max_length=1024)
    is_active: bool = True
    # «Новинка»: shown in «Новые поступления» on the home page.
    is_new: bool = False
    variants: list[VariantIn] = Field(default_factory=list)

    # One spelling per group: «Цветочные » is «Цветочные», a blank one is none.
    _trim = field_validator("category", "longevity", mode="before")(_blank_to_none)


class ProductUpdate(BaseModel):
    brand_id: int | None = None
    category_id: int | None = None
    name: str | None = Field(default=None, min_length=1, max_length=255)
    type: str | None = Field(default=None, max_length=32)
    category: str | None = Field(default=None, max_length=128)
    gender: Gender | None = None
    longevity: str | None = Field(default=None, max_length=64)
    top_notes: str | None = None
    mid_notes: str | None = None
    base_notes: str | None = None
    description: str | None = None
    # Other names customers search by: "соваж", "баккара".
    search_names: str | None = Field(default=None, max_length=1000)
    image_url: str | None = Field(default=None, max_length=1024)
    is_active: bool | None = None
    is_new: bool | None = None

    _trim = field_validator("category", "longevity", mode="before")(_blank_to_none)


class AdminBrandBrief(ORMModel):
    id: int
    name: str


class AdminProductOut(ORMModel):
    id: int
    brand_id: int
    # The node of the catalog tree (GET /admin/categories); null: not placed yet.
    category_id: int | None = None
    # The section's kind: which fields the product and its variants have.
    kind: CategoryKind = CategoryKind.perfume
    brand: AdminBrandBrief
    name: str
    type: str | None
    category: str | None
    gender: Gender | None
    longevity: str | None
    top_notes: str | None
    mid_notes: str | None
    base_notes: str | None
    description: str | None
    search_names: str | None = None
    image_url: str | None
    is_active: bool
    is_new: bool = False
    new_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    variants: list[AdminVariantOut]
    # Why customers can't buy it («скрыт», «нет цены», «цена 0», «все объёмы скрыты», «распивы
    # выключены»: services/decants.not_sold_reason); null: it is on sale.
    not_sold_reason: str | None = None


class DecantPricesIn(BaseModel):
    """The prices of a product's decants: one of «₸ за мл», a multiplier of the bottle's price
    per ml, or the prices by size (ml → retail price)."""

    per_ml: MoneyIn | None = Field(default=None, gt=0)
    multiplier: Decimal | None = Field(default=None, gt=0, le=20)
    prices: dict[int, MoneyIn] | None = None
    # Also tick them «На сайте».
    show: bool = False

    @model_validator(mode="after")
    def one_way(self):
        given = [x for x in (self.per_ml, self.multiplier, self.prices) if x is not None]
        if len(given) != 1:
            raise ValueError("Укажите цену за мл, множитель или цены распивов")
        if self.prices is not None and not self.prices:
            raise ValueError("Укажите цены распивов")
        return self


class DecantPricesOut(BaseModel):
    product: AdminProductOut
    # Decants whose price or tick changed.
    changed: int
    # The shop's «Показывать распивы»: off, customers see no decant whatever their prices.
    show_decants: bool


class DecantBulkIn(BaseModel):
    multiplier: Decimal = Field(default=Decimal("1.5"), gt=0, le=20)
    brand_id: int | None = None
    category_id: int | None = None
    # Only products none of whose decants has a price yet.
    only_empty: bool = False
    # The rows chosen in the preview; given, the filters above are not used.
    product_ids: list[int] | None = Field(default=None, max_length=2000)
    # Also tick the priced decants «На сайте».
    show: bool = True
    dry_run: bool = True


class DecantBulkPrice(BaseModel):
    variant_id: int
    volume_ml: int
    current: Money
    price: Money | None
    is_active: bool


class DecantBulkRow(BaseModel):
    product_id: int
    brand: str
    name: str
    bottle_ml: int | None = None
    bottle_price: Money | None = None
    per_ml: Money | None = None
    decants: list[DecantBulkPrice]
    # Why this product gets no prices: «нет флакона с ценой», «нет распивов», …
    problem: str | None = None


class DecantBulkOut(BaseModel):
    dry_run: bool
    rows: list[DecantBulkRow]
    # Products that would get (or got) prices; decants that changed when applied.
    ready: int
    changed: int = 0
    show_decants: bool


class ProductsBulkAction(StrEnum):
    show = "show"
    hide = "hide"
    category = "category"
    gender = "gender"
    is_new = "is_new"


class ProductsBulkIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=500)
    action: ProductsBulkAction
    # category: the section's id; gender: a Gender or null; is_new: true / false.
    value: int | str | bool | None = None


class ProductsBulkOut(BaseModel):
    updated: int
    # Of the products just shown, those customers still can't buy (no price, hidden volumes…).
    not_sold: int = 0


class BrandMergeIn(BaseModel):
    into_id: int


# ---------- Users ----------


class AdminUserOut(UserOut):
    is_active: bool
    orders_count: int = 0


class AdminUserCreate(BaseModel):
    email: EmailStr
    password: NewPassword
    role: UserRole = UserRole.retail
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)
    company_name: str | None = Field(default=None, max_length=255)

    @field_validator("email")
    @classmethod
    def lower(cls, v: str) -> str:
        return v.strip().lower()


class AdminUserUpdate(BaseModel):
    role: UserRole | None = None
    is_active: bool | None = None
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)
    company_name: str | None = Field(default=None, max_length=255)
    wholesale_requested: bool | None = None
    password: OptionalNewPassword = None


# ---------- Orders ----------


class AdminOrderItemOut(OrderItemOut):
    # Units that were not in stock at checkout (ordered from a supplier). Admin only.
    backordered: int
    # From the catalog product (not kept in the order line): for the delivery note.
    product_type: str | None = None
    gender: Gender | None = None


class AdminOrderOut(OrderOut):
    items: list[AdminOrderItemOut]
    user_id: int | None
    user_email: str | None
    created_by_email: str | None
    admin_note: str | None
    # An order the staff entered for a customer: where it was taken (None: placed by them).
    taken_via: TakenVia | None = None
    # The payment of an order not sold at the till, as marked (method in payment_method).
    paid_at: datetime | None = None
    paid_amount: Money | None = None
    paid_by_email: str | None = None
    # The number of the cash register's fiscal check, as typed.
    fiscal_receipt: str | None = None
    # Current stock of the order's volumes: below zero, backordered units have not arrived yet.
    variant_stock: dict[int, int] = {}


class AdminOrderBrief(ORMModel):
    id: int
    channel: OrderChannel
    status: OrderStatus
    total_amount: Money
    returned_amount: Money
    customer_role: str
    payment_method: PaymentMethod | None
    contact_name: str | None
    contact_phone: str | None
    user_email: str | None
    items_count: int
    # Some units were not in stock at checkout.
    has_backorder: bool = False
    created_at: datetime
    # The buyer's account (None: a guest or a walk-in customer).
    user_id: int | None = None
    taken_via: TakenVia | None = None
    # When the payment of an order not sold at the till was marked (None: not marked).
    paid_at: datetime | None = None


class OrderCountsOut(BaseModel):
    # Orders per status with the list's other filters (the status buttons' numbers).
    total: int
    by_status: dict[str, int]


class OrderStatusUpdate(BaseModel):
    status: OrderStatus | None = None
    admin_note: str | None = Field(default=None, max_length=5000)
    # The buyer's contacts and the delivery address, fixed by the manager (left out = no change).
    contact_name: str | None = Field(default=None, max_length=255)
    contact_phone: str | None = Field(default=None, max_length=64)
    delivery_city: str | None = Field(default=None, max_length=128)
    delivery_address: str | None = Field(default=None, max_length=2000)
    # The fiscal check's number, typed after the cash register printed it (owner and cashier).
    # Unlike the contacts, a blank (or null) number sent is a clear; left out = no change.
    fiscal_receipt: str | None = Field(default=None, max_length=64)

    _blank = field_validator(
        "contact_name",
        "contact_phone",
        "delivery_city",
        "delivery_address",
        "fiscal_receipt",
        mode="before",
    )(_blank_to_none)


class OrderItemQty(BaseModel):
    order_item_id: int
    # As many as a new line may hold (OrderItemAdd); older apps only lower.
    quantity: int = Field(ge=0, le=10_000)


class OrderItemAdd(BaseModel):
    variant_id: int
    quantity: int = Field(ge=1, le=10_000)


class OrderItemsEditIn(BaseModel):
    # New quantities of the order's lines (0 removes a line). Older apps only lower them.
    items: list[OrderItemQty] = Field(default_factory=list, max_length=200)
    # Volumes added to the order, priced as its buyer would be priced now.
    add: list[OrderItemAdd] = Field(default_factory=list, max_length=200)
    reason: str | None = Field(default=None, max_length=500)
    # Work the edit out and answer the order as it would be, without saving anything: the edit
    # panel's preview of new prices, backorders and the total.
    dry_run: bool = False

    @model_validator(mode="after")
    def check(self):
        if not self.items and not self.add:
            raise ValueError("Нечего менять")
        if len({i.order_item_id for i in self.items}) != len(self.items):
            raise ValueError("Позиция указана несколько раз")
        if len({a.variant_id for a in self.add}) != len(self.add):
            raise ValueError("Один и тот же товар добавлен несколько раз")
        return self

    _blank = field_validator("reason", mode="before")(_blank_to_none)


class ReturnItemIn(BaseModel):
    order_item_id: int
    quantity: int = Field(ge=1)
    restock: bool = True


class ReturnIn(BaseModel):
    items: list[ReturnItemIn] = Field(min_length=1, max_length=200)
    # How the money was given back: the drawer's «Итоги смены» count it by this (every client
    # has always sent it).
    refund_method: PaymentMethod
    reason: str | None = Field(default=None, max_length=1000)
    # Made by the site or app for one «Оформить возврат»: a retry with it returns the order with
    # the return already recorded. Optional: older apps send none.
    request_key: str | None = Field(default=None, min_length=8, max_length=64)

    _blank = field_validator("reason", mode="before")(_blank_to_none)

    @field_validator("items")
    @classmethod
    def unique_items(cls, v: list[ReturnItemIn]) -> list[ReturnItemIn]:
        ids = [i.order_item_id for i in v]
        if len(ids) != len(set(ids)):
            raise ValueError("Позиция указана несколько раз")
        return v


class OrderPaymentIn(BaseModel):
    """«Отметить оплату» of an order not sold at the till."""

    method: PaymentMethod
    # When the money came (a transfer seen later); none = now. Not in the future, at most
    # services/orders.PAYMENT_DAYS_BACK days ago.
    paid_at: AwareDatetime | None = None
    fiscal_receipt: str | None = Field(default=None, max_length=64)

    _blank = field_validator("fiscal_receipt", mode="before")(_blank_to_none)


class NewOrderItemIn(BaseModel):
    variant_id: int
    quantity: int = Field(ge=1, le=10_000)


def _unique_lines(v: list[NewOrderItemIn]) -> list[NewOrderItemIn]:
    ids = [i.variant_id for i in v]
    if len(ids) != len(set(ids)):
        raise ValueError("Один и тот же вариант товара указан несколько раз")
    return v


class NewOrderQuoteIn(BaseModel):
    """The prices of an order the staff are entering, for the chosen customer (none = retail)."""

    customer_id: int | None = None
    items: list[NewOrderItemIn] = Field(default_factory=list, max_length=200)

    _unique = field_validator("items")(_unique_lines)


class NewOrderIn(BaseModel):
    """«Новый заказ»: an order a customer made in WhatsApp, Instagram or by phone, entered by the
    owner or a cashier. Priced and stocked like a checkout by the customer (their role; none =
    retail), status «Новый»."""

    customer_id: int | None = None
    # A guest's name and phone (required without a customer; with one, they replace the
    # account's for this order).
    contact_name: str | None = Field(default=None, max_length=255)
    contact_phone: str | None = Field(default=None, max_length=64)
    delivery_city: str | None = Field(default=None, max_length=128)
    delivery_address: str | None = Field(default=None, max_length=2000)
    items: list[NewOrderItemIn] = Field(min_length=1, max_length=200)
    taken_via: TakenVia
    # The manager's note (admin_note: the customer doesn't see it).
    admin_note: str | None = Field(default=None, max_length=5000)
    # The total the form showed: an order that came to another total is refused (409).
    expected_total: Decimal | None = None
    # Made by the form for this order: a retry with it returns the order already placed.
    request_key: str | None = Field(default=None, min_length=8, max_length=64)

    _blank = field_validator(
        "contact_name",
        "contact_phone",
        "delivery_city",
        "delivery_address",
        "admin_note",
        mode="before",
    )(_blank_to_none)
    _unique = field_validator("items")(_unique_lines)


# ---------- Store sales ----------


class PaymentSummary(BaseModel):
    # None: sales or refunds recorded without a payment method.
    method: PaymentMethod | None
    sales: int = 0
    sales_total: Money = 0
    refunds: int = 0
    refunds_total: Money = 0
    net_total: Money = 0


class ShiftSummary(BaseModel):
    sales: int
    sales_total: Money
    refunds: int
    refunds_total: Money
    net_total: Money
    by_payment: list[PaymentSummary]
    # Of the refunds: money given back for orders placed on the site or in the app (a parcel
    # brought back to the shop), counted in the totals above as well.
    online_refunds: int = 0
    online_refunds_total: Money = 0
    # Of the sales: payments of orders not sold at the till (a site order or one taken in
    # WhatsApp, paid in the shop or by transfer), on the day they were marked as paid.
    online_payments: int = 0
    online_payments_total: Money = 0


class StoreSummaryOut(BaseModel):
    """«Итоги смены»: a day's store sales and refunds (shop time zone)."""

    date: date
    # Sales the user rang up and refunds they gave.
    mine: ShiftSummary
    # Everyone's: the owner only (None for a cashier).
    everyone: ShiftSummary | None = None


class StoreSaleItemIn(BaseModel):
    variant_id: int
    quantity: int = Field(ge=1, le=10_000)
    discount_percent: Decimal = Field(default=Decimal(0), ge=0, le=100, decimal_places=2)


class StoreSaleIn(BaseModel):
    items: list[StoreSaleItemIn] = Field(min_length=1, max_length=200)
    # None => the linked customer's best tier, or retail for an anonymous buyer.
    price_tier: PriceTier | None = None
    customer_id: int | None = None
    customer_name: str | None = Field(default=None, max_length=255)
    customer_phone: str | None = Field(default=None, max_length=64)
    payment_method: PaymentMethod = PaymentMethod.cash
    comment: str | None = Field(default=None, max_length=2000)
    # The number of the fiscal check the cash register printed for this sale (a note).
    fiscal_receipt: str | None = Field(default=None, max_length=64)
    # The total the till showed on its button: a sale whose total came out different is refused
    # (409) instead of being recorded at a sum the customer didn't pay.
    expected_total: Decimal | None = None
    # Made by the till for this sale: a retry with it returns the sale already recorded.
    request_key: str | None = Field(default=None, min_length=8, max_length=64)

    _blank = field_validator(
        "customer_name", "customer_phone", "comment", "fiscal_receipt", mode="before"
    )(_blank_to_none)

    @field_validator("items")
    @classmethod
    def unique_variants(cls, v: list[StoreSaleItemIn]) -> list[StoreSaleItemIn]:
        ids = [i.variant_id for i in v]
        if len(ids) != len(set(ids)):
            raise ValueError("Один и тот же вариант товара указан несколько раз")
        return v


class StoreQuoteIn(StoreSaleIn):
    # The draft receipt may be empty while the admin is still scanning.
    items: list[StoreSaleItemIn] = Field(default_factory=list, max_length=200)


class StoreQuoteLine(BaseModel):
    variant_id: int
    product_id: int
    brand_name: str
    product_name: str
    volume_ml: int | None
    option: str = ""
    is_tester: bool = False
    is_decant: bool = False
    sku: str | None
    image_url: str | None
    quantity: int
    stock: int
    available: bool
    list_price: Money
    # The cashier's discount as entered; unit_price may come from a promotion instead.
    discount_percent: float
    unit_price: Money
    line_total: Money
    # A promotion gave a better price than the cashier's discount (they don't add up).
    promotion_title: str | None = None
    # The volume's cost, for the margin the till shows on request (admin data).
    cost_price: Money | None = None


class StoreQuoteOut(BaseModel):
    price_tier: PriceTier
    max_discount_percent: float
    lines: list[StoreQuoteLine]
    unavailable_variant_ids: list[int]
    subtotal: Money
    discount_total: Money
    total: Money
    errors: list[str]
    can_submit: bool


class VariantSearchItem(BaseModel):
    variant_id: int
    product_id: int
    brand_name: str
    product_name: str
    volume_ml: int | None
    option: str = ""
    is_tester: bool = False
    is_decant: bool = False
    sku: str | None
    image_url: str | None
    stock: int
    retail_price: Money
    wholesale_price: Money | None
    bulk_price: Money | None
    cost_price: Money | None = None
    is_active: bool = True
    product_active: bool


class StockMovementOut(ORMModel):
    id: int
    variant_id: int
    volume_ml: int | None
    option: str = ""
    is_tester: bool = False
    is_decant: bool = False
    delta: int
    stock_after: int
    reason: StockReason
    order_id: int | None
    receipt_id: int | None = None
    count_id: int | None = None
    user_email: str | None
    note: str | None
    created_at: datetime


class PriceChangeOut(BaseModel):
    id: int
    variant_id: int
    volume_ml: int | None
    option: str = ""
    is_tester: bool = False
    is_decant: bool = False
    field: PriceField
    old_value: Money | None
    new_value: Money | None
    source: str
    user_email: str | None
    created_at: datetime


# ---------- Pricing settings ----------


class PricingSettingsIO(ORMModel):
    mode: PricingMode
    wholesale_min_order_amount: MoneyIn
    bulk_min_order_amount: MoneyIn
    wholesale_min_item_qty: int = Field(ge=1)
    bulk_min_item_qty: int = Field(ge=1)
    max_store_discount_percent: Decimal = Field(default=Decimal(10), ge=0, le=100)
    show_next_tier: bool = True
    next_tier_terms: str | None = Field(default=None, max_length=2000)
    # Left out (older apps): unchanged.
    show_decants: bool | None = None

    @model_validator(mode="after")
    def bulk_not_below_wholesale(self):
        if self.bulk_min_order_amount < self.wholesale_min_order_amount:
            raise ValueError("Порог крупного опта по сумме должен быть не ниже порога опта")
        if self.bulk_min_item_qty < self.wholesale_min_item_qty:
            raise ValueError("Порог крупного опта по количеству должен быть не ниже порога опта")
        return self


class PricingSettingsPatch(BaseModel):
    """PATCH /admin/settings/pricing: one switch, the rest of the settings as they are (the app's
    «Показывать распивы» saves on its own, so it must not resend thresholds it read earlier)."""

    show_decants: bool


class PricingSettingsOut(BaseModel):
    mode: PricingMode
    wholesale_min_order_amount: Money
    bulk_min_order_amount: Money
    wholesale_min_item_qty: int
    bulk_min_item_qty: int
    max_store_discount_percent: float
    show_next_tier: bool
    show_decants: bool = True
    next_tier_terms: str | None
    updated_at: datetime


# ---------- Import / uploads / stats ----------


class ImportRowError(BaseModel):
    row: int
    error: str


class ImportReport(BaseModel):
    dry_run: bool
    rows_total: int
    rows_skipped: int
    brands_created: int
    products_created: int
    products_updated: int
    variants_created: int
    variants_updated: int
    # Rows read as testers (a "Тестер" column, or "tester" in the name / volume / type).
    tester_rows: int = 0
    # Barcodes added to variants (a barcode alone doesn't count as an updated variant).
    barcodes_added: int = 0
    # The file has a stock column («Остаток»), how many volumes' stock it would change (new ones
    # with stock included; a minus is never changed), and whether this run writes it.
    stock_column: bool = False
    stock_changes: int = 0
    stock_written: bool = False
    errors: list[ImportRowError]
    unmapped_columns: list[str]


class UploadOut(BaseModel):
    url: str
    # A product photo was brought to the shop format (white square); note says why not.
    normalized: bool = False
    note: str | None = None


class StatsOut(BaseModel):
    users_by_role: dict[str, int]
    wholesale_requests: int
    orders_by_status: dict[str, int]
    # Revenue is money actually taken: delivered orders (store sales are delivered at once),
    # net of refunds. Orders still in progress are counted separately.
    revenue_total: Money
    refunds_total: Money
    revenue_by_channel: dict[str, Money]
    store_sales_today: int
    # Today's store sales less every refund given today for store sales (as before; installed
    # apps show it as «Продажи в магазине сегодня»).
    store_revenue_today: Money
    # Volumes with stock below zero: customers ordered them, the shop must get them.
    variants_backordered: int
    units_backordered: int
    # Placed but not delivered yet (new, processing, shipped): not revenue until handed over.
    pending_orders: int
    pending_total: Money
    # Gross profit of sales with a known cost, and the revenue it was earned on.
    gross_profit: Money
    costed_revenue: Money
    # Stock at average cost; volumes in stock whose cost is unknown.
    stock_value: Money
    variants_without_cost: int
    products_total: int
    products_without_variants: int
    variants_low_stock: int
    brands_total: int
    # Active volumes with 1–5 left (what the shop calls «мало»: app/availability.LOW_STOCK) and
    # with none; each tile of the overview opens the products list filtered the same way.
    variants_few: int = 0
    variants_out: int = 0
    # Products switched on for the site that customers can't buy (the `not_sold` filter).
    products_not_sold: int = 0
    # The money figures' period: days back from today, shop time zone (None = all time).
    period_days: int | None = None
    # Delivered orders in the period (store sales included).
    delivered_orders: int = 0
    # Today's store sales less returns of those very sales (today's selling), and the money given
    # back today for store sales of earlier days: the two add up to store_revenue_today.
    store_sales_net_today: Money = 0
    store_refunds_today_older: Money = 0
    # Drafts not posted yet: «Нужно сделать».
    receipts_draft: int = 0
    counts_draft: int = 0


class FieldValue(BaseModel):
    name: str
    count: int


class FieldValuesOut(BaseModel):
    """What the product form suggests: values the catalog already has, the commonest first."""

    # Olfactory groups (Product.category).
    groups: list[FieldValue]
    longevity: list[FieldValue]
