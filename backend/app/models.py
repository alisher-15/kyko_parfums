from __future__ import annotations

import enum
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    Computed,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Table,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app import top_brands
from app.db import Base

MONEY = Numeric(12, 2)
MARKUP = Numeric(12, 4)


class UserRole(enum.StrEnum):
    retail = "retail"
    wholesale = "wholesale"
    bulk_wholesale = "bulk_wholesale"
    # The owner: the whole admin panel.
    admin = "admin"
    # Staff with part of it (app/permissions.py); they buy at retail prices like anyone.
    cashier = "cashier"
    warehouse = "warehouse"


class Gender(enum.StrEnum):
    female = "female"
    male = "male"
    unisex = "unisex"


class OrderStatus(enum.StrEnum):
    new = "new"
    processing = "processing"
    shipped = "shipped"
    delivered = "delivered"
    cancelled = "cancelled"


class PriceTier(enum.StrEnum):
    retail = "retail"
    wholesale = "wholesale"
    bulk = "bulk"


class OrderChannel(enum.StrEnum):
    online = "online"  # placed by the customer on the website
    store = "store"  # sold in the physical shop and entered by an admin


class PaymentMethod(enum.StrEnum):
    cash = "cash"
    card = "card"
    transfer = "transfer"  # Kaspi / bank transfer
    other = "other"


class TakenVia(enum.StrEnum):
    """Where the staff took an order they entered for a customer (orders.taken_via)."""

    whatsapp = "whatsapp"
    instagram = "instagram"
    phone = "phone"
    other = "other"


class EventKind(enum.StrEnum):
    # The shop's own statistics (services/analytics.py): a product page opened, a search with
    # its number of results, a volume put in the cart, a visit beginning (`session_start`: the
    # site after 30 min idle, the app's cold start or return after 30 min) and a tap on the
    # floating WhatsApp button (`whatsapp_click`), where orders are agreed. A new kind needs a
    # migration of the CHECK (0027); until then the server drops it (services/analytics.record).
    view = "view"
    search = "search"
    cart = "cart"
    session_start = "session_start"
    whatsapp_click = "whatsapp_click"


class PriceField(enum.StrEnum):
    cost = "cost"
    retail = "retail"
    wholesale = "wholesale"
    bulk = "bulk"


class StockReason(enum.StrEnum):
    online_order = "online_order"
    store_sale = "store_sale"
    order_cancel = "order_cancel"
    manual = "manual"  # admin edited the stock number by hand
    import_ = "import"
    order_edit = "order_edit"  # items removed from an order before it was handed over
    order_return = "return"  # goods brought back after the sale
    receipt = "receipt"  # goods received from a supplier (posted stock receipt)
    inventory = "inventory"  # stock count: the number was set to what was counted


class DocumentStatus(enum.StrEnum):
    """Stock receipts and stock counts are drafts until posted; posting changes the stock."""

    draft = "draft"
    posted = "posted"


class OrderEventKind(enum.StrEnum):
    created = "created"
    status = "status"
    edited = "edited"
    returned = "returned"


class CategoryKind(enum.StrEnum):
    """What a section sells, which decides a product's fields (`categories.check_variant`)."""

    # Perfumes have a concentration (EDP, EDT…), notes, an olfactory group and longevity; every
    # variant has a volume in ml, and a volume may have a tester.
    perfume = "perfume"
    # Creams, make-up: a volume if it has one, else an option («10 г», «оттенок 02»).
    cosmetics = "cosmetics"
    # Bags and the like: no volume and no testers; variants are options («Чёрная», «Большая»).
    accessories = "accessories"


class HomeAudience(enum.StrEnum):
    """Who sees a home page block (services/home.py)."""

    all = "all"
    # Everyone but wholesale buyers: retail customers, guests and staff.
    retail = "retail"
    # Wholesale and bulk wholesale customers.
    wholesale = "wholesale"


class PricingMode(enum.StrEnum):
    # Tier is chosen once for the whole order by its total amount.
    order_total = "order_total"
    # Tier is chosen per order line by the quantity of that variant.
    item_quantity = "item_quantity"


class PriceFormat(enum.StrEnum):
    # 1С «Прайс-лист»: «Номенклатура», a price in dollars and «ОПТ,ЦЕНА» in tenge (Канат).
    usd_1c = "usd_1c"
    # «ШТРИХ - КОД», the name, «ПРИМ» (TEST = a tester) and «ОПТ» in tenge (Эрик).
    barcode_kzt = "barcode_kzt"


def volume_label(
    volume_ml: int | None,
    is_tester: bool = False,
    option: str | None = "",
    is_decant: bool = False,
) -> str:
    """How a variant is named everywhere: "100 мл", "100 мл, тестер", "10 мл, распив",
    "Чёрная", "50 мл, 02". Empty for the only variant of a product without volumes and options
    (a bag)."""
    parts = [f"{volume_ml} мл"] if volume_ml else []
    if option:
        parts.append(option)
    if is_tester:
        parts.append("тестер")
    if is_decant:
        parts.append("распив")
    return ", ".join(parts)


def item_label(
    name: str,
    volume_ml: int | None,
    is_tester: bool = False,
    option: str | None = "",
    is_decant: bool = False,
) -> str:
    """ "Coco Mademoiselle, 100 мл" — the name alone when the variant has no label."""
    label = volume_label(volume_ml, is_tester, option, is_decant)
    return f"{name}, {label}" if label else name


def _enum(e: type[enum.Enum], name: str) -> Enum:
    # Stored as VARCHAR + CHECK: easier to extend than native PG enums.
    return Enum(
        e,
        name=name,
        native_enum=False,
        create_constraint=True,
        length=32,
        values_callable=lambda x: [m.value for m in x],
    )


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class User(TimestampMixin, Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[UserRole] = mapped_column(
        _enum(UserRole, "user_role"), default=UserRole.retail, server_default="retail"
    )
    full_name: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(64))
    company_name: Mapped[str | None] = mapped_column(String(255))
    # User asked for a better price level (retail -> wholesale, wholesale -> bulk);
    # an admin reviews and changes the role manually. requested_role says which one.
    wholesale_requested: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false"
    )
    requested_role: Mapped[UserRole | None] = mapped_column(_enum(UserRole, "requested_role"))
    upgrade_request_note: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    # Bumped on password change/reset to invalidate outstanding refresh tokens.
    token_version: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    orders: Mapped[list[Order]] = relationship(back_populates="user", foreign_keys="Order.user_id")


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class Brand(TimestampMixin, Base):
    __tablename__ = "brands"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    logo_url: Mapped[str | None] = mapped_column(String(1024))
    description: Mapped[str | None] = mapped_column(Text)
    # In the running line of brands on the home page. A new brand gets it when its name is a top
    # house (app/top_brands.py), whichever way it is created (admin panel, import, seed).
    is_top: Mapped[bool] = mapped_column(
        Boolean,
        server_default=false(),
        default=lambda ctx: top_brands.is_top(ctx.get_current_parameters().get("name")),
    )
    # The name as it sounds, written by the database (search_fold, migration 0018).
    search_text: Mapped[str | None] = mapped_column(
        Text, Computed("search_fold(name)", persisted=True)
    )

    products: Mapped[list[Product]] = relationship(back_populates="brand")


class Category(TimestampMixin, Base):
    """A node of the catalog tree, edited in «Разделы»: a section at the top («Парфюмерия»,
    «Наборы», «Макияж»), groups and kinds below («Губы» → «Помада»), three levels at most.

    The sections are the tiles at the top of the home page, with their picture. `kind` is the
    section's: a new node takes its parent's, and moving a node gives its subtree the kind of its
    new section (services/categories.py). It decides which fields a product has.
    """

    __tablename__ = "categories"
    __table_args__ = (CheckConstraint("parent_id <> id", name="ck_category_not_own_parent"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("categories.id", ondelete="RESTRICT"), index=True
    )
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[CategoryKind] = mapped_column(
        _enum(CategoryKind, "category_kind"), default=CategoryKind.cosmetics
    )
    # Order among siblings (tiles, menus and lists), smaller first.
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # The tile's picture (R2); without one the shop shows a photo of the section's products.
    image_url: Mapped[str | None] = mapped_column(String(1024))

    parent: Mapped[Category | None] = relationship(remote_side="Category.id")


# Names are unique among siblings, whatever the letter case (sections: parent_id NULL).
Index(
    "uq_categories_parent_name",
    func.coalesce(Category.parent_id, 0),
    func.lower(Category.name),
    unique=True,
)


class Product(TimestampMixin, Base):
    __tablename__ = "products"

    id: Mapped[int] = mapped_column(primary_key=True)
    brand_id: Mapped[int] = mapped_column(ForeignKey("brands.id", ondelete="RESTRICT"), index=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    # Where the product is in the catalog tree; NULL = not placed yet (treated as a perfume).
    category_id: Mapped[int | None] = mapped_column(
        ForeignKey("categories.id", ondelete="RESTRICT"), index=True
    )
    # EDP / EDT / Parfum / Extrait / EDC / ... — free text, normalized on import.
    type: Mapped[str | None] = mapped_column(String(32))
    # Olfactory group ("Цветочные", "Древесные", ...). Not the catalog tree (category_id): the
    # name stays for the API the apps already read.
    category: Mapped[str | None] = mapped_column(String(128), index=True)
    gender: Mapped[Gender | None] = mapped_column(_enum(Gender, "gender"))
    longevity: Mapped[str | None] = mapped_column(String(64))
    top_notes: Mapped[str | None] = mapped_column(Text)
    mid_notes: Mapped[str | None] = mapped_column(Text)
    base_notes: Mapped[str | None] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    # Other names customers search by ("соваж", "баккара"), set in the admin panel.
    search_names: Mapped[str | None] = mapped_column(Text)
    # Name, type and other names as they sound, written by the database (search_fold).
    search_text: Mapped[str | None] = mapped_column(
        Text,
        Computed(
            "search_fold(name || ' ' || coalesce(type, '') || ' ' || coalesce(search_names, ''))",
            persisted=True,
        ),
    )
    image_url: Mapped[str | None] = mapped_column(String(1024))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    # Marked "Новинка" by an admin: shown in «Новые поступления» on the home page, the latest
    # marked first. NULL = not marked.
    new_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)

    brand: Mapped[Brand] = relationship(back_populates="products")
    catalog_category: Mapped[Category | None] = relationship()
    variants: Mapped[list[ProductVariant]] = relationship(
        back_populates="product",
        cascade="all, delete-orphan",
        # Bottles first, then testers; each by volume, then option.
        order_by=(
            "[ProductVariant.is_decant, ProductVariant.is_tester, "
            "ProductVariant.volume_ml, ProductVariant.option]"
        ),
    )

    @property
    def is_new(self) -> bool:
        return self.new_at is not None

    @property
    def kind(self) -> CategoryKind:
        """The section's kind; products not placed yet are perfumes."""
        node = self.catalog_category
        return node.kind if node is not None else CategoryKind.perfume


class ProductVariant(TimestampMixin, Base):
    __tablename__ = "product_variants"
    __table_args__ = (
        CheckConstraint("volume_ml > 0", name="ck_variant_volume_positive"),
        CheckConstraint("NOT (is_decant AND is_tester)", name="ck_variant_decant_not_tester"),
        CheckConstraint("retail_price >= 0", name="ck_variant_retail_price"),
        CheckConstraint("wholesale_price IS NULL OR wholesale_price >= 0", name="ck_variant_wh"),
        CheckConstraint("bulk_price IS NULL OR bulk_price >= 0", name="ck_variant_bulk"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    # NULL: no volume (a bag); perfumes always have one (categories.check_variant).
    volume_ml: Mapped[int | None] = mapped_column(Integer)
    # What else tells the product's variants apart: a colour, a size, a shade. "" = nothing.
    # Variants are unique by (volume, option, tester): see the index below the class.
    option: Mapped[str] = mapped_column(String(64), default="", server_default="")
    # A tester of this volume: the same perfume in plain packaging, with its own prices, stock
    # and barcodes. It shares the product's photos.
    is_tester: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # A decant («распив»): a few ml of the perfume poured into a small bottle and sold apart, with
    # its own volume, prices, stock and barcodes, like a tester. Customers see decants only while
    # PricingSettings.show_decants is on (services/decants.py). Never a tester at once.
    is_decant: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    sku: Mapped[str | None] = mapped_column(String(64), unique=True)
    # Below zero: customers ordered more than the shop has (backorder); receipts fill it first.
    stock: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    retail_price: Mapped[Decimal] = mapped_column(MONEY, active_history=True)
    # NULL => falls back to the next cheaper-for-us tier (bulk -> wholesale -> retail).
    wholesale_price: Mapped[Decimal | None] = mapped_column(MONEY, active_history=True)
    bulk_price: Mapped[Decimal | None] = mapped_column(MONEY, active_history=True)
    photo_url: Mapped[str | None] = mapped_column(String(1024))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    # Average purchase cost of one unit in stock: moving average over posted receipts,
    # or set by hand. NULL = unknown, the margin of such sales is not counted.
    cost_price: Mapped[Decimal | None] = mapped_column(MONEY, active_history=True)
    # Markup on the cost for each price level, percent, remembered when the prices or the cost are
    # set by hand (services/markups.py). NULL = not known (no cost, or no such price).
    retail_markup: Mapped[Decimal | None] = mapped_column(MARKUP)
    wholesale_markup: Mapped[Decimal | None] = mapped_column(MARKUP)
    bulk_markup: Mapped[Decimal | None] = mapped_column(MARKUP)

    product: Mapped[Product] = relationship(back_populates="variants")
    barcodes: Mapped[list[VariantBarcode]] = relationship(
        back_populates="variant", cascade="all, delete-orphan", order_by="VariantBarcode.id"
    )

    @property
    def label(self) -> str:
        return item_label(
            f"{self.product.brand.name} {self.product.name}",
            self.volume_ml,
            self.is_tester,
            self.option,
            self.is_decant,
        )


# A product has one variant of each volume, option, tester and decant (the option whatever the
# case).
Index(
    "uq_variant_product_volume_option_tester",
    ProductVariant.product_id,
    func.coalesce(ProductVariant.volume_ml, 0),
    func.lower(ProductVariant.option),
    ProductVariant.is_tester,
    ProductVariant.is_decant,
    unique=True,
)


class VariantBarcode(Base):
    """A barcode printed on the goods (EAN-13 and the like). A volume can have several
    (different suppliers, box and bottle). A tester has its own codes: it is its own variant."""

    __tablename__ = "variant_barcodes"

    id: Mapped[int] = mapped_column(primary_key=True)
    variant_id: Mapped[int] = mapped_column(
        ForeignKey("product_variants.id", ondelete="CASCADE"), index=True
    )
    code: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    variant: Mapped[ProductVariant] = relationship(back_populates="barcodes")


class Supplier(TimestampMixin, Base):
    """A supplier whose price lists set the cost (services/suppliers.py). The main one's price is
    the cost of a volume; the others' count where the main one has no price."""

    __tablename__ = "suppliers"
    __table_args__ = (
        Index("uq_suppliers_main", "is_main", unique=True, postgresql_where=text("is_main")),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(64), unique=True)
    is_main: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    price_format: Mapped[PriceFormat] = mapped_column(_enum(PriceFormat, "price_format"))


class SupplierPriceList(Base):
    """One uploaded price list file, applied."""

    __tablename__ = "supplier_price_lists"

    id: Mapped[int] = mapped_column(primary_key=True)
    supplier_id: Mapped[int] = mapped_column(
        ForeignKey("suppliers.id", ondelete="CASCADE"), index=True
    )
    file_name: Mapped[str] = mapped_column(String(255))
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # Lines with a price; of them matched to a volume and not (lines marked «не наш товар» are in
    # neither).
    lines: Mapped[int] = mapped_column(Integer)
    matched: Mapped[int] = mapped_column(Integer)
    unmatched: Mapped[int] = mapped_column(Integer)
    uploaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class SupplierPrice(Base):
    """A volume's price at a supplier, from that supplier's latest price list that had it."""

    __tablename__ = "supplier_prices"
    __table_args__ = (
        UniqueConstraint("supplier_id", "variant_id", name="uq_supplier_prices_variant"),
        CheckConstraint("price >= 0", name="ck_supplier_prices_price"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    supplier_id: Mapped[int] = mapped_column(ForeignKey("suppliers.id", ondelete="CASCADE"))
    variant_id: Mapped[int] = mapped_column(
        ForeignKey("product_variants.id", ondelete="CASCADE"), index=True
    )
    price: Mapped[Decimal] = mapped_column(MONEY)
    price_usd: Mapped[Decimal | None] = mapped_column(MONEY)
    # The price list line it came from, as the supplier names it.
    line: Mapped[str] = mapped_column(String(512))
    price_list_id: Mapped[int | None] = mapped_column(
        ForeignKey("supplier_price_lists.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    supplier: Mapped[Supplier] = relationship()


class SupplierLink(Base):
    """A price list line (as the supplier names it) and the volume it is; no volume = not ours.
    Lines with a known barcode need none."""

    __tablename__ = "supplier_links"
    __table_args__ = (UniqueConstraint("supplier_id", "key", name="uq_supplier_links_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    supplier_id: Mapped[int] = mapped_column(ForeignKey("suppliers.id", ondelete="CASCADE"))
    # The line with spaces and case evened out (services/price_lists.line_key).
    key: Mapped[str] = mapped_column(String(512))
    line: Mapped[str] = mapped_column(String(512))
    variant_id: Mapped[int | None] = mapped_column(
        ForeignKey("product_variants.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    variant: Mapped[ProductVariant | None] = relationship()


class Order(TimestampMixin, Base):
    __tablename__ = "orders"
    __table_args__ = (
        UniqueConstraint("request_key", name="uq_orders_request_key"),
        # «Хиты продаж» and the reports read the orders of the last days (migration 0036).
        Index("ix_orders_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # NULL for an anonymous walk-in customer in the shop.
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    channel: Mapped[OrderChannel] = mapped_column(
        _enum(OrderChannel, "order_channel"),
        default=OrderChannel.online,
        server_default="online",
        index=True,
    )
    status: Mapped[OrderStatus] = mapped_column(
        _enum(OrderStatus, "order_status"),
        default=OrderStatus.new,
        server_default="new",
        index=True,
    )
    total_amount: Mapped[Decimal] = mapped_column(MONEY)
    # Role of the buyer at checkout time (roles can change later).
    customer_role: Mapped[UserRole] = mapped_column(_enum(UserRole, "order_customer_role"))
    payment_method: Mapped[PaymentMethod | None] = mapped_column(
        _enum(PaymentMethod, "payment_method")
    )
    # Admin who entered a store sale.
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # Contacts and delivery are required for online orders (see CheckoutIn), optional in the shop.
    contact_name: Mapped[str | None] = mapped_column(String(255))
    contact_phone: Mapped[str | None] = mapped_column(String(64))
    contact_email: Mapped[str | None] = mapped_column(String(255))
    delivery_city: Mapped[str | None] = mapped_column(String(128))
    delivery_address: Mapped[str | None] = mapped_column(Text)
    comment: Mapped[str | None] = mapped_column(Text)
    admin_note: Mapped[str | None] = mapped_column(Text)
    # A key the site or app makes for one checkout or till sale: sending it again (a retry after a
    # timeout) returns the order already placed instead of placing a second one.
    request_key: Mapped[str | None] = mapped_column(String(64))
    # Where an online order came from (CheckoutIn): "web", "ios" or "android", the app's version,
    # and the first touch of the site's visit (utm_source or the referring host, utm_medium,
    # utm_campaign). Facts of the order only: never the device id of the statistics, so those
    # stay not linked to a person.
    platform: Mapped[str | None] = mapped_column(String(16))
    app_version: Mapped[str | None] = mapped_column(String(32))
    source: Mapped[str | None] = mapped_column(String(100))
    medium: Mapped[str | None] = mapped_column(String(100))
    campaign: Mapped[str | None] = mapped_column(String(100))
    # An order the staff entered for a customer who ordered in WhatsApp, Instagram, by phone…
    # (POST /admin/orders; channel online, priced and stocked like a checkout). None: placed by
    # the customer, or a till sale.
    taken_via: Mapped[TakenVia | None] = mapped_column(_enum(TakenVia, "order_taken_via"))
    # The payment of an order not sold at the till, marked by the owner or a cashier
    # (POST /admin/orders/{id}/payment; method in payment_method, the amount as it was then):
    # counted in «Итоги смены» on the day of paid_at. A till sale is paid when it is recorded
    # and keeps these empty.
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    paid_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    paid_amount: Mapped[Decimal | None] = mapped_column(MONEY)
    # The number of the fiscal check the cash register printed (a note: no register link).
    fiscal_receipt: Mapped[str | None] = mapped_column(String(64))

    user: Mapped[User | None] = relationship(back_populates="orders", foreign_keys=[user_id])
    created_by: Mapped[User | None] = relationship(foreign_keys=[created_by_id])
    paid_by: Mapped[User | None] = relationship(foreign_keys=[paid_by_id])
    items: Mapped[list[OrderItem]] = relationship(
        back_populates="order", cascade="all, delete-orphan", order_by="OrderItem.id"
    )
    returns: Mapped[list[OrderReturn]] = relationship(
        back_populates="order", cascade="all, delete-orphan", order_by="OrderReturn.id"
    )
    events: Mapped[list[OrderEvent]] = relationship(
        back_populates="order", cascade="all, delete-orphan", order_by="OrderEvent.id"
    )

    @property
    def returned_amount(self) -> Decimal:
        return sum((r.refund_amount for r in self.returns), Decimal(0))

    @property
    def fully_returned(self) -> bool:
        return bool(self.returns) and all(i.quantity == i.returned_quantity for i in self.items)

    @property
    def net_total(self) -> Decimal:
        """What the customer finally paid: order total minus refunds."""
        return self.total_amount - self.returned_amount

    @property
    def user_email(self) -> str | None:
        return self.user.email if self.user else None

    @property
    def created_by_email(self) -> str | None:
        return self.created_by.email if self.created_by else None

    @property
    def paid_by_email(self) -> str | None:
        return self.paid_by.email if self.paid_by else None

    @property
    def discount_total(self) -> Decimal:
        return sum(((i.list_price - i.price_applied) * i.quantity for i in self.items), Decimal(0))


class OrderItem(Base):
    __tablename__ = "order_items"
    # 0 = the line was removed by a manager before the order was handed over.
    __table_args__ = (
        CheckConstraint("quantity >= 0", name="ck_order_item_quantity"),
        CheckConstraint("backordered >= 0", name="ck_order_item_backordered"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), index=True)
    # SET NULL: the order keeps its snapshot even if the variant is deleted from the catalog.
    variant_id: Mapped[int | None] = mapped_column(
        ForeignKey("product_variants.id", ondelete="SET NULL"), index=True
    )
    quantity: Mapped[int] = mapped_column(Integer)
    # Quantity at checkout, before any manager edits.
    original_quantity: Mapped[int] = mapped_column(Integer)
    # Units that were not in stock at checkout: the manager gets them from a supplier
    # (usually 1-2 days) or removes them from the order.
    backordered: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Price-list price of the chosen tier and the final unit price after the discount.
    list_price: Mapped[Decimal] = mapped_column(MONEY)
    discount_percent: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=0, server_default="0")
    price_applied: Mapped[Decimal] = mapped_column(MONEY)
    price_tier: Mapped[PriceTier] = mapped_column(_enum(PriceTier, "price_tier"))
    # Snapshot of what was bought.
    brand_name: Mapped[str] = mapped_column(String(255))
    product_name: Mapped[str] = mapped_column(String(255))
    # Indexed for «Хиты продаж» (units sold per product, migration 0036).
    product_id: Mapped[int | None] = mapped_column(Integer, index=True)
    volume_ml: Mapped[int | None] = mapped_column(Integer)
    option: Mapped[str] = mapped_column(String(64), default="", server_default="")
    is_tester: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_decant: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # The promotion the unit price came from (its discount is in discount_percent).
    promotion_id: Mapped[int | None] = mapped_column(
        ForeignKey("promotions.id", ondelete="SET NULL"), index=True
    )
    promotion_title: Mapped[str | None] = mapped_column(String(255))
    # Cost of one unit when it was sold (the variant's average cost then); NULL = unknown.
    cost_price: Mapped[Decimal | None] = mapped_column(MONEY)

    order: Mapped[Order] = relationship(back_populates="items")
    variant: Mapped[ProductVariant | None] = relationship()
    return_items: Mapped[list[OrderReturnItem]] = relationship(back_populates="order_item")

    @property
    def line_total(self) -> Decimal:
        return self.price_applied * self.quantity

    @property
    def label(self) -> str:
        return item_label(
            self.product_name, self.volume_ml, self.is_tester, self.option, self.is_decant
        )

    @property
    def returned_quantity(self) -> int:
        return sum(r.quantity for r in self.return_items)


class PricingSettings(Base):
    """Single-row table (id=1) with wholesale threshold rules, editable in the admin panel."""

    __tablename__ = "pricing_settings"
    __table_args__ = (CheckConstraint("id = 1", name="ck_pricing_settings_singleton"),)

    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    mode: Mapped[PricingMode] = mapped_column(
        _enum(PricingMode, "pricing_mode"),
        default=PricingMode.order_total,
        server_default="order_total",
    )
    wholesale_min_order_amount: Mapped[Decimal] = mapped_column(
        MONEY, default=0, server_default="0"
    )
    bulk_min_order_amount: Mapped[Decimal] = mapped_column(MONEY, default=0, server_default="0")
    wholesale_min_item_qty: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    bulk_min_item_qty: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    # Show wholesale customers the bulk price as their "next price" (upsell teaser).
    show_next_tier: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    # The shop-wide switch for decants: a kill switch, on by default (migration 0030). Off hides all
    # decants from customers (the till and the admin panel always see them); on, each decant is
    # seen when it is ticked and priced.
    show_decants: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    # Conditions for getting bulk prices, shown next to the teaser.
    next_tier_terms: Mapped[str | None] = mapped_column(Text)
    # Largest discount an admin may give per line in a store sale.
    max_store_discount_percent: Mapped[Decimal] = mapped_column(
        Numeric(5, 2), default=10, server_default="10"
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PriceChange(Base):
    """A volume's cost or price changed: from what, to what, where from (the admin panel, an
    import, a supplier's price list, a receipt) and who. Written by services/price_history."""

    __tablename__ = "price_changes"
    __table_args__ = (Index("ix_price_changes_variant_id", "variant_id", "created_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    variant_id: Mapped[int] = mapped_column(ForeignKey("product_variants.id", ondelete="CASCADE"))
    field: Mapped[PriceField] = mapped_column(_enum(PriceField, "price_field"))
    old_value: Mapped[Decimal | None] = mapped_column(MONEY)
    new_value: Mapped[Decimal | None] = mapped_column(MONEY)
    source: Mapped[str] = mapped_column(String(255))
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    user: Mapped[User | None] = relationship()


class StockMovement(Base):
    """Journal of every stock change, so the current number can always be explained."""

    __tablename__ = "stock_movements"

    id: Mapped[int] = mapped_column(primary_key=True)
    variant_id: Mapped[int] = mapped_column(
        ForeignKey("product_variants.id", ondelete="CASCADE"), index=True
    )
    delta: Mapped[int] = mapped_column(Integer)
    stock_after: Mapped[int] = mapped_column(Integer)
    reason: Mapped[StockReason] = mapped_column(_enum(StockReason, "stock_reason"))
    order_id: Mapped[int | None] = mapped_column(
        ForeignKey("orders.id", ondelete="SET NULL"), index=True
    )
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # The document behind a receipt / stock count movement.
    receipt_id: Mapped[int | None] = mapped_column(
        ForeignKey("stock_receipts.id", ondelete="SET NULL"), index=True
    )
    count_id: Mapped[int | None] = mapped_column(
        ForeignKey("stock_counts.id", ondelete="SET NULL"), index=True
    )
    note: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )

    variant: Mapped[ProductVariant] = relationship()
    order: Mapped[Order | None] = relationship()
    user: Mapped[User | None] = relationship()


class StockReceipt(TimestampMixin, Base):
    """Goods received from a supplier. A draft is filled by scanning; posting adds the stock
    and updates the average cost of each volume."""

    __tablename__ = "stock_receipts"

    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[DocumentStatus] = mapped_column(
        _enum(DocumentStatus, "receipt_status"),
        default=DocumentStatus.draft,
        server_default="draft",
        index=True,
    )
    supplier: Mapped[str | None] = mapped_column(String(255))
    # The supplier's invoice number.
    number: Mapped[str | None] = mapped_column(String(64))
    note: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    posted_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))

    created_by: Mapped[User | None] = relationship(foreign_keys=[created_by_id])
    posted_by: Mapped[User | None] = relationship(foreign_keys=[posted_by_id])
    items: Mapped[list[StockReceiptItem]] = relationship(
        back_populates="receipt", cascade="all, delete-orphan", order_by="StockReceiptItem.id"
    )

    @property
    def total_quantity(self) -> int:
        return sum(i.quantity for i in self.items)

    @property
    def total_cost(self) -> Decimal:
        return sum((i.cost_price * i.quantity for i in self.items if i.cost_price), Decimal(0))


class StockReceiptItem(Base):
    __tablename__ = "stock_receipt_items"
    __table_args__ = (
        UniqueConstraint("receipt_id", "variant_id", name="uq_receipt_item_variant"),
        CheckConstraint("quantity > 0", name="ck_receipt_item_quantity"),
        CheckConstraint("cost_price IS NULL OR cost_price >= 0", name="ck_receipt_item_cost"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    receipt_id: Mapped[int] = mapped_column(
        ForeignKey("stock_receipts.id", ondelete="CASCADE"), index=True
    )
    # SET NULL + label: the document stays readable if the product is deleted later.
    variant_id: Mapped[int | None] = mapped_column(
        ForeignKey("product_variants.id", ondelete="SET NULL"), index=True
    )
    label: Mapped[str] = mapped_column(String(512))
    quantity: Mapped[int] = mapped_column(Integer)
    # Purchase price of one unit; NULL = unknown (the average cost is left as it is).
    cost_price: Mapped[Decimal | None] = mapped_column(MONEY)

    receipt: Mapped[StockReceipt] = relationship(back_populates="items")
    variant: Mapped[ProductVariant | None] = relationship()


class StockCount(TimestampMixin, Base):
    """Stock count (inventory). Counted quantities replace the stock of the counted volumes;
    volumes that were not counted are left as they are."""

    __tablename__ = "stock_counts"

    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[DocumentStatus] = mapped_column(
        _enum(DocumentStatus, "count_status"),
        default=DocumentStatus.draft,
        server_default="draft",
        index=True,
    )
    note: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    posted_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))

    created_by: Mapped[User | None] = relationship(foreign_keys=[created_by_id])
    posted_by: Mapped[User | None] = relationship(foreign_keys=[posted_by_id])
    items: Mapped[list[StockCountItem]] = relationship(
        back_populates="count", cascade="all, delete-orphan", order_by="StockCountItem.id"
    )


class StockCountItem(Base):
    __tablename__ = "stock_count_items"
    __table_args__ = (
        UniqueConstraint("count_id", "variant_id", name="uq_count_item_variant"),
        CheckConstraint("counted >= 0", name="ck_count_item_counted"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    count_id: Mapped[int] = mapped_column(
        ForeignKey("stock_counts.id", ondelete="CASCADE"), index=True
    )
    variant_id: Mapped[int | None] = mapped_column(
        ForeignKey("product_variants.id", ondelete="SET NULL"), index=True
    )
    label: Mapped[str] = mapped_column(String(512))
    counted: Mapped[int] = mapped_column(Integer)
    # What the shop expected on the shelf (stock + units in orders not shipped yet) when the
    # line was last counted: posting applies counted − baseline to the stock as it is then, so
    # a sale, a receipt or a shipped order between the scan and the posting is kept. None: a line
    # from before migration 0037 (posted the old way, from the stock at posting).
    baseline: Mapped[int | None] = mapped_column(Integer)
    # What the posting compared the count with (the baseline, or the stock and orders then).
    expected: Mapped[int | None] = mapped_column(Integer)

    count: Mapped[StockCount] = relationship(back_populates="items")
    variant: Mapped[ProductVariant | None] = relationship()


class OrderReturn(Base):
    """Goods brought back after a sale. An order can have several partial returns."""

    __tablename__ = "order_returns"
    __table_args__ = (UniqueConstraint("request_key", name="uq_order_returns_request_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), index=True)
    refund_amount: Mapped[Decimal] = mapped_column(MONEY)
    refund_method: Mapped[PaymentMethod | None] = mapped_column(
        _enum(PaymentMethod, "refund_method")
    )
    reason: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # Made by the site or app for one press of «Оформить возврат»: a retry with it returns the
    # return already recorded instead of giving the money back twice.
    request_key: Mapped[str | None] = mapped_column(String(64))

    order: Mapped[Order] = relationship(back_populates="returns")
    created_by: Mapped[User | None] = relationship()
    items: Mapped[list[OrderReturnItem]] = relationship(
        back_populates="order_return", cascade="all, delete-orphan", order_by="OrderReturnItem.id"
    )

    @property
    def created_by_email(self) -> str | None:
        return self.created_by.email if self.created_by else None


class OrderReturnItem(Base):
    __tablename__ = "order_return_items"
    __table_args__ = (CheckConstraint("quantity > 0", name="ck_return_item_quantity"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    return_id: Mapped[int] = mapped_column(
        ForeignKey("order_returns.id", ondelete="CASCADE"), index=True
    )
    order_item_id: Mapped[int] = mapped_column(
        ForeignKey("order_items.id", ondelete="CASCADE"), index=True
    )
    quantity: Mapped[int] = mapped_column(Integer)
    # False = defective / damaged: written off instead of going back on sale.
    restock: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    amount: Mapped[Decimal] = mapped_column(MONEY)

    order_return: Mapped[OrderReturn] = relationship(back_populates="items")
    order_item: Mapped[OrderItem] = relationship(back_populates="return_items")

    @property
    def product_label(self) -> str:
        return f"{self.order_item.brand_name} {self.order_item.label}"


class OrderEvent(Base):
    """Human-readable order history shown to the admin and the customer."""

    __tablename__ = "order_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), index=True)
    kind: Mapped[OrderEventKind] = mapped_column(_enum(OrderEventKind, "order_event_kind"))
    message: Mapped[str] = mapped_column(Text)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    order: Mapped[Order] = relationship(back_populates="events")


promotion_brands = Table(
    "promotion_brands",
    Base.metadata,
    Column("promotion_id", ForeignKey("promotions.id", ondelete="CASCADE"), primary_key=True),
    Column("brand_id", ForeignKey("brands.id", ondelete="CASCADE"), primary_key=True, index=True),
)

# A section covers the products of its whole subtree (services/promotions.covers).
promotion_categories = Table(
    "promotion_categories",
    Base.metadata,
    Column("promotion_id", ForeignKey("promotions.id", ondelete="CASCADE"), primary_key=True),
    Column(
        "category_id", ForeignKey("categories.id", ondelete="CASCADE"), primary_key=True, index=True
    ),
)

promotion_products = Table(
    "promotion_products",
    Base.metadata,
    Column("promotion_id", ForeignKey("promotions.id", ondelete="CASCADE"), primary_key=True),
    Column(
        "product_id", ForeignKey("products.id", ondelete="CASCADE"), primary_key=True, index=True
    ),
)


class Promotion(TimestampMixin, Base):
    """A promotion: a banner on the home page and, optionally, a discount off the retail price.

    It runs from starts_on to ends_on inclusive, in the shop's time zone (settings.timezone), and
    covers the whole catalog or the brands, catalog sections (with their subtrees) and products
    listed. See services/promotions.py.
    """

    __tablename__ = "promotions"
    __table_args__ = (
        CheckConstraint(
            "discount_percent IS NULL OR (discount_percent > 0 AND discount_percent < 100)",
            name="ck_promotion_discount",
        ),
        CheckConstraint(
            "starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on",
            name="ck_promotion_dates",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text)
    # The banner picture.
    image_url: Mapped[str | None] = mapped_column(String(1024))
    # The picture is a finished banner with its own text: the site shows it whole, without
    # writing the title, dates and discount over it. Ignored without a picture.
    image_only: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Percent off the retail price. NULL = a banner only, prices don't change.
    discount_percent: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    # NULL = from now on / until switched off.
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    all_products: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    brands: Mapped[list[Brand]] = relationship(secondary=promotion_brands, order_by="Brand.name")
    products: Mapped[list[Product]] = relationship(
        secondary=promotion_products, order_by="Product.name"
    )
    categories: Mapped[list[Category]] = relationship(
        secondary=promotion_categories, order_by="Category.name"
    )


class HomeBlock(Base):
    """The owner's settings of one home page block: its place, shown or not, a title and a hint
    of their own, the dates it runs and who sees it (services/home.py).

    The blocks themselves are drawn by the site and the app; `key` names one of them
    (services/home.BLOCKS). A NULL title or subtitle means the block's own words.
    """

    __tablename__ = "home_blocks"
    __table_args__ = (
        CheckConstraint(
            "audience IN ('all', 'retail', 'wholesale')", name="ck_home_block_audience"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(32), unique=True)
    position: Mapped[int] = mapped_column(Integer)
    hidden: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    title: Mapped[str | None] = mapped_column(String(120))
    subtitle: Mapped[str | None] = mapped_column(String(200))
    # Inclusive, in the shop's time zone; NULL = from now on / with no end.
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    audience: Mapped[str] = mapped_column(
        String(16), default=HomeAudience.all.value, server_default=HomeAudience.all.value
    )


class ExchangeRate(Base):
    """Single-row table (id=1): the dollar rate shown on the site (see services/rates.py).

    The rate is taken from mig.kz and remembered, and the admin's adjustment (a few tenge either
    way) is added to it. A rate typed by hand (manual_rate) is only a stand-in while mig.kz has
    never answered: the first rate read from mig.kz replaces and clears it.
    """

    __tablename__ = "exchange_rates"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_exchange_rates_singleton"),
        CheckConstraint("adjustment >= -50 AND adjustment <= 50", name="ck_exchange_adjustment"),
        CheckConstraint("manual_rate IS NULL OR manual_rate > 0", name="ck_exchange_manual_rate"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    # Tenge per dollar as last read from the source; NULL until the first successful read.
    source_rate: Mapped[Decimal | None] = mapped_column(Numeric(10, 2))
    source_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Last attempt to read the source (successful or not), and why the last attempt failed.
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source_error: Mapped[str | None] = mapped_column(String(255))
    # Tenge added to the source rate.
    adjustment: Mapped[Decimal] = mapped_column(Numeric(6, 2), default=0, server_default="0")
    # A rate typed by the admin, used only while source_rate is NULL.
    manual_rate: Mapped[Decimal | None] = mapped_column(Numeric(10, 2))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    @property
    def effective_rate(self) -> Decimal | None:
        """The rate the site uses: the source rate plus the adjustment, else the manual one."""
        if self.source_rate is not None:
            return self.source_rate + self.adjustment
        return self.manual_rate


class TelegramRecipient(Base):
    """A Telegram chat (a person or a group) that gets the new-order messages.

    Connected by the admin with a link to the shop's bot (services/telegram.py) and removed in
    the admin panel; the bot's token is TELEGRAM_BOT_TOKEN.
    """

    __tablename__ = "telegram_recipients"

    id: Mapped[int] = mapped_column(primary_key=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, unique=True)
    # The name the chat had when it was connected: "Айгерим (@aigerim)", "Kyko заказы".
    title: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class OrderNotification(Base):
    """One message about a new online order that must go out: Telegram to one connected chat
    (`target` = its chat id), a push to one of the staff's phones (`target` = its
    `push_tokens.id`) or the email to the customer.

    Written with the order, in the same transaction, and sent after the response with a few
    tries; what is still unsent when the app stops is sent again when it starts
    (services/notifications.py). `sent_at` set = done, never sent again (sent, or its order
    was cancelled first: then `last_error` says so); `failed_at` = given up.
    """

    __tablename__ = "order_notifications"
    __table_args__ = (
        UniqueConstraint("order_id", "kind", "target", name="uq_order_notifications_target"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"))
    # "telegram", "push" or "email" (notifications.TELEGRAM / PUSH / EMAIL).
    kind: Mapped[str] = mapped_column(String(16))
    target: Mapped[str] = mapped_column(String(64), default="", server_default="")
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Why the last try failed (no secrets: the services' own error texts).
    last_error: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    order: Mapped[Order] = relationship()


class AnalyticsEvent(Base):
    """What shoppers look at and search for, from the site and the app (POST /api/events).

    Anonymous: a random id the device made for itself, never a name, phone or account; staff
    are left out. Read by «Аналитика» in the admin panel (services/analytics.py).
    """

    __tablename__ = "analytics_events"
    __table_args__ = (
        Index("ix_analytics_events_created_at", "created_at"),
        Index("ix_analytics_events_kind_created_at", "kind", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    kind: Mapped[EventKind] = mapped_column(_enum(EventKind, "event_kind"))
    # The site or the phone's own random id, kept on the device.
    device: Mapped[str] = mapped_column(String(64))
    # "web", "ios" or "android".
    platform: Mapped[str] = mapped_column(String(16))
    product_id: Mapped[int | None] = mapped_column(Integer)
    # A search as typed (trimmed, lower case) and how many products it found.
    query: Mapped[str | None] = mapped_column(String(100))
    results: Mapped[int | None] = mapped_column(Integer)
    # The app's version (app.json), so a release or an update that hurts can be seen.
    app_version: Mapped[str | None] = mapped_column(String(32))
    # Rarer facts of a kind: a session's first touch (`source`, `medium`, `campaign` from the
    # link's utm_*, `referrer` host), a WhatsApp click's `context` (the page or screen).
    props: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DeviceLogin(Base):
    """A phone that signs in by Face ID or a fingerprint («Войти по Face ID» in the app).

    After a sign-in with the password the app may make one (POST /me/device-logins): the shop
    keeps only the hash of its secret, and the phone keeps the secret in the Keychain/Keystore
    and hands it over (POST /auth/device-login) after the phone's own biometric check. It stops
    working when the user's token_version moves on (a password change or reset, a block, an
    account deletion) and when the app turns it off (POST /auth/device-logins/forget).
    """

    __tablename__ = "device_logins"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # sha256 of the secret (32 random bytes): a leaked table signs nobody in.
    secret_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # The phone's model («iPhone 15»), for the customer's own curiosity.
    name: Mapped[str | None] = mapped_column(String(100))
    # The user's token_version when it was made: any later bump revokes it.
    token_version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RevokedSession(Base):
    """A session ended by «Выйти» (POST /auth/logout).

    Every token pair of a sign-in carries its session id (``sid``) through refreshes; a row here
    makes the refresh and the access tokens of that session stop working at once. Tokens issued
    before sessions existed carry no ``sid`` and are not affected. A row is needed only until the
    latest refresh token the session could have got expires (``expires_at``), and is deleted
    after that.
    """

    __tablename__ = "revoked_sessions"

    session_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PushToken(Base):
    """A phone that gets the customer's order notifications: an Expo push token from the app.

    Registered by the app after the customer allows notifications (POST /me/push-tokens) and
    removed on logout or when Expo says the app is gone from the phone (services/push.py).
    One token belongs to one user: signing in as someone else on the same phone moves it.
    """

    __tablename__ = "push_tokens"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token: Mapped[str] = mapped_column(String(255), unique=True)
    # "ios" / "android", for the admin's curiosity only.
    platform: Mapped[str | None] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class FragranceRef(Base):
    """One fragrance of a public fragrance database (Parfumo), from its sitemap: the brand and
    name as they are in the page's address. The suggested card of a price list line is found
    among these, so each suggestion reads one page instead of searching the other site
    (services/fragrance_source.py). The whole list is replaced on a refresh."""

    __tablename__ = "fragrance_refs"

    id: Mapped[int] = mapped_column(primary_key=True)
    brand_slug: Mapped[str] = mapped_column(String(255))
    name_slug: Mapped[str] = mapped_column(String(512))
    # Folded for matching (fragrance_source.fold): lower case, Latin letters, single spaces.
    brand_key: Mapped[str] = mapped_column(String(255), index=True)
    name_key: Mapped[str] = mapped_column(String(512))
    loaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class FragrancePage(Base):
    """What one fragrance page said (photo, notes, accords, year...), kept so a suggestion
    asks the other site once. Facts only, never its text."""

    __tablename__ = "fragrance_pages"

    url: Mapped[str] = mapped_column(String(1024), primary_key=True)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
