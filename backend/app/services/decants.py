"""Decants («распивы»): a few ml of a perfume sold apart, a variant like a tester
(ProductVariant.is_decant). They can be filled in before the shop shows them. A customer sees a
decant only when all three hold: the shop's switch `PricingSettings.show_decants` is on, the
decant itself is shown (`is_active`, the «Показывать на сайте» tick of its row) and it has a
price (every volume needs one: `customer_visible`); the server refuses to sell any other one.
The admin panel always sees them.

`create_missing` makes the whole catalog's decants in one go, hidden and unpriced (price 0,
stock 0): the owner prices them one by one and ticks them on."""

from sqlalchemy import ColumnElement, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.models import CategoryKind, Product, ProductVariant
from app.services import decant_images
from app.services.settings import get_pricing_settings

SIZES = (3, 5, 10)


def shown(db: Session) -> bool:
    return get_pricing_settings(db).show_decants


def customer_visible(db: Session) -> ColumnElement[bool]:
    """The variants customers can see and buy: active and priced (a volume at 0 ₸ would be sold
    for nothing), and decants only while they are shown."""
    priced = ProductVariant.is_active & (ProductVariant.retail_price > 0)
    if shown(db):
        return priced
    return priced & ~ProductVariant.is_decant


def no_volumes() -> ColumnElement[bool]:
    """A product with no priced volume, shown or hidden (the «Без цен / объёмов» filter and
    tile): no volumes at all, only the empty decants every new perfume gets, or only volumes at
    0 ₸, like a card made from a price line without a price. These are the cards to price."""
    return ~Product.variants.any(ProductVariant.retail_price > 0)


def visible_variants(db: Session, variants) -> list:
    """The same filter for variants already loaded in Python."""
    show = shown(db)
    return [v for v in variants if v.is_active and v.retail_price > 0 and (not v.is_decant or show)]


# Why a product is not on sale on the site (the admin list's badge, `not_sold_reason`).
HIDDEN = "скрыт"
NO_PRICE = "нет цены"
ZERO_PRICE = "цена 0"
ALL_HIDDEN = "все объёмы скрыты"
DECANTS_OFF = "распивы выключены"


def not_sold_reason(product: Product, show: bool) -> str | None:
    """Why customers can't buy the product, or None when they can: shown, with a volume customers
    see at a price above 0 (the products list's `not_sold` filter, `on_sale`). `show` is the
    shop's «Показывать распивы». A perfume whose only volumes are the empty decants every new
    card gets is «нет цены»; a volume shown at 0 ₸ is «цена 0»."""
    if not product.is_active:
        return HIDDEN
    variants = product.variants
    if any(v.is_active and v.retail_price > 0 and (not v.is_decant or show) for v in variants):
        return None
    if any(v.is_active and not v.is_decant and not v.retail_price for v in variants):
        return ZERO_PRICE
    filled = [v for v in variants if v.retail_price > 0]
    if not filled:
        return NO_PRICE
    if not show and any(v.is_decant and v.is_active for v in filled):
        return DECANTS_OFF
    return ALL_HIDDEN


def on_sale(db: Session) -> ColumnElement[bool]:
    """Products customers can buy: shown, with a volume they see at a price above 0."""
    return Product.is_active & Product.variants.any(
        customer_visible(db) & (ProductVariant.retail_price > 0)
    )


def not_on_sale(db: Session) -> ColumnElement[bool]:
    """«Не продаётся на сайте»: products switched on for the site that customers still can't buy
    (hidden ones are «Скрытые», a filter of their own)."""
    return Product.is_active & ~Product.variants.any(
        customer_visible(db) & (ProductVariant.retail_price > 0)
    )


def find_products(db: Session, query: str) -> list[Product]:
    """Products named by a pilot filter: an id, or words of «бренд название» (every word must
    be in it, case ignored). The caller checks that exactly one came back."""
    query = query.strip()
    if query.isdigit():
        found = db.get(Product, int(query))
        return [found] if found else []
    words = query.lower().split()
    rows = db.scalars(
        select(Product).options(joinedload(Product.brand)).order_by(Product.id)
    ).unique()
    return [p for p in rows if all(w in f"{p.brand.name} {p.name}".lower() for w in words)]


def decant_sizes(product: Product) -> set[int | None]:
    """The sizes this product already has a decant of."""
    return {v.volume_ml for v in product.variants if v.is_decant and not v.option}


def add_decant(product: Product, size: int) -> None:
    """A hidden, unpriced decant of `size` ml: it appears on the site once priced and ticked."""
    product.variants.append(
        ProductVariant(
            volume_ml=size,
            option="",
            is_tester=False,
            is_decant=True,
            retail_price=0,
            stock=0,
            is_active=False,
            # The generic atomizer picture of this size, as attach-decant-images would set; the
            # product's own composite (with its bottle) replaces it once it is rendered.
            photo_url=decant_images.url_for(size),
        )
    )


def add_missing_to_new(product: Product, kind: CategoryKind, sizes: tuple[int, ...] = SIZES) -> int:
    """For a perfume card just made: the decants of every size it lacks, so the owner only has to
    price them. Does nothing for cosmetics and accessories. Returns how many it added."""
    if kind != CategoryKind.perfume:
        return 0
    have = decant_sizes(product)
    missing = [size for size in sizes if size not in have]
    for size in missing:
        add_decant(product, size)
    return len(missing)


def create_missing(
    db: Session,
    sizes: tuple[int, ...] = SIZES,
    apply: bool = False,
    only: set[int] | None = None,
) -> dict:
    """A hidden decant of each size for every perfume that has none of that size yet. Nothing is
    changed or removed that exists; run again and it finds nothing to do. Without `apply` the
    session is left untouched. Returns the counts per size and a few samples."""
    products = db.scalars(
        select(Product)
        .options(
            selectinload(Product.variants),
            joinedload(Product.brand),
            joinedload(Product.catalog_category),
        )
        .order_by(Product.id)
    ).unique()
    counts = {size: 0 for size in sizes}
    skipped = already = 0
    samples: list[str] = []
    for product in products:
        if only is not None and product.id not in only:
            continue
        if product.kind != CategoryKind.perfume:
            skipped += 1
            continue
        for size in sizes:
            if size in decant_sizes(product):
                already += 1
                continue
            counts[size] += 1
            if len(samples) < 5:
                samples.append(f"#{product.id} {product.brand.name} {product.name}: {size} мл")
            if apply:
                add_decant(product, size)
    return {"created": counts, "already": already, "not_perfume": skipped, "samples": samples}
