"""Which promotions run today and which products they cover.

A promotion runs when it is switched on and today (in the shop's time zone, settings.timezone)
is between its start and end dates, both inclusive. It covers the whole catalog or the brands,
catalog sections (each with everything under it) and products listed. Prices are in pricing.py
(Deal, promo_price); the SQL here mirrors them for catalog sorting and filtering.
"""

from collections.abc import Iterable
from datetime import date

from sqlalchemy import Date, and_, cast, exists, func, literal, or_, select
from sqlalchemy.orm import Session, aliased

from app.config import get_settings
from app.models import (
    Category,
    PriceTier,
    Product,
    ProductVariant,
    Promotion,
    promotion_brands,
    promotion_categories,
    promotion_products,
)
from app.pricing import Deal
from app.services.categories import MAX_DEPTH, load_tree


def today_expr():
    """Today's date in the shop's time zone, computed by the database."""
    return cast(func.timezone(get_settings().timezone, func.now()), Date)


def shop_today(db: Session) -> date:
    return db.scalar(select(today_expr()))


def running():
    """SQL condition: the promotion is on today."""
    today = today_expr()
    return and_(
        Promotion.is_active,
        or_(Promotion.starts_on.is_(None), Promotion.starts_on <= today),
        or_(Promotion.ends_on.is_(None), Promotion.ends_on >= today),
    )


def _in_listed_section(category_id):
    """SQL condition: a section the promotion lists is the product's own or one above it.

    The tree is at most MAX_DEPTH deep, so the product's section and its ancestors are a fixed
    chain of parents (no recursive query in every catalog list)."""
    levels = [aliased(Category) for _ in range(MAX_DEPTH - 1)]
    stmt = (
        select(literal(1))
        .select_from(promotion_categories)
        .join(levels[0], levels[0].id == category_id)
    )
    for upper, lower in zip(levels[1:], levels, strict=False):
        stmt = stmt.outerjoin(upper, upper.id == lower.parent_id)
    chain = [levels[0].id] + [level.parent_id for level in levels]
    return (
        stmt.where(
            promotion_categories.c.promotion_id == Promotion.id,
            or_(*(promotion_categories.c.category_id == c for c in chain)),
        )
        .correlate_except(promotion_categories, *levels)
        .exists()
    )


def covers(product_id, brand_id, category_id):
    """SQL condition: the promotion covers the product with these id columns.

    The EXISTS clauses take Promotion and Product from the enclosing queries, however deep.
    """
    return or_(
        Promotion.all_products,
        exists()
        .where(
            promotion_products.c.promotion_id == Promotion.id,
            promotion_products.c.product_id == product_id,
        )
        .correlate_except(promotion_products),
        exists()
        .where(
            promotion_brands.c.promotion_id == Promotion.id,
            promotion_brands.c.brand_id == brand_id,
        )
        .correlate_except(promotion_brands),
        _in_listed_section(category_id),
    )


def discounts():
    """Subquery (product_id, discount): the best running discount of each product that has one.

    Worked out once per query for the whole catalog, so a list doesn't look up the promotions
    again for every volume (see price_expr).
    """
    return (
        select(
            Product.id.label("product_id"),
            func.max(Promotion.discount_percent).label("discount"),
        )
        .join(
            Promotion,
            and_(
                running(),
                Promotion.discount_percent.is_not(None),
                covers(Product.id, Product.brand_id, Product.category_id),
            ),
        )
        .group_by(Product.id)
        .subquery("discounts")
    )


def price_expr(tier: PriceTier, discount):
    """SQL counterpart of the price a customer of this tier pays: the tier price, or the
    promotion price when it is lower (see pricing.deal_price).

    `discount`: the `discount` column of discounts(), which the caller outer-joins to the
    variants by product."""
    if tier == PriceTier.bulk:
        tier_price = func.coalesce(
            ProductVariant.bulk_price, ProductVariant.wholesale_price, ProductVariant.retail_price
        )
    elif tier == PriceTier.wholesale:
        tier_price = func.coalesce(ProductVariant.wholesale_price, ProductVariant.retail_price)
    else:
        tier_price = ProductVariant.retail_price
    promo = func.round(ProductVariant.retail_price * (100 - discount) / 100)
    # LEAST ignores NULL: without a discount it is the tier price.
    return func.least(tier_price, promo)


def in_promotion(promotion_id: int):
    """SQL condition on Product: the promotion covers it (running or not)."""
    return (
        exists()
        .where(
            Promotion.id == promotion_id, covers(Product.id, Product.brand_id, Product.category_id)
        )
        .correlate_except(Promotion)
    )


def deals_for(db: Session, products: Iterable[Product]) -> dict[int, Deal]:
    """The best running discount of each product that has one, keyed by product id."""
    products = list(products)
    if not products:
        return {}
    promos = db.scalars(
        select(Promotion).where(running(), Promotion.discount_percent.is_not(None))
    ).all()
    if not promos:
        return {}
    ids = [p.id for p in promos]
    brands: dict[int, set[int]] = {}
    for promotion_id, brand_id in db.execute(
        select(promotion_brands.c.promotion_id, promotion_brands.c.brand_id).where(
            promotion_brands.c.promotion_id.in_(ids)
        )
    ):
        brands.setdefault(promotion_id, set()).add(brand_id)
    listed: dict[int, set[int]] = {}
    for promotion_id, product_id in db.execute(
        select(promotion_products.c.promotion_id, promotion_products.c.product_id).where(
            promotion_products.c.promotion_id.in_(ids),
            promotion_products.c.product_id.in_([p.id for p in products]),
        )
    ):
        listed.setdefault(promotion_id, set()).add(product_id)
    # A listed section covers its whole subtree (as the catalog's category filter does).
    sections: dict[int, set[int]] = {}
    rows = db.execute(
        select(promotion_categories.c.promotion_id, promotion_categories.c.category_id).where(
            promotion_categories.c.promotion_id.in_(ids)
        )
    ).all()
    if rows:
        tree = load_tree(db)
        for promotion_id, category_id in rows:
            if category_id in tree.by_id:
                sections.setdefault(promotion_id, set()).update(tree.subtree_ids(category_id))

    deals: dict[int, Deal] = {}
    for product in products:
        best = max(
            (
                p
                for p in promos
                if p.all_products
                or product.brand_id in brands.get(p.id, ())
                or product.id in listed.get(p.id, ())
                or product.category_id in sections.get(p.id, ())
            ),
            key=lambda p: (p.discount_percent, -p.id),
            default=None,
        )
        if best is not None:
            deals[product.id] = Deal(best.id, best.title, best.discount_percent, best.ends_on)
    return deals


def deals_for_variants(db: Session, variants: Iterable[ProductVariant]) -> dict[int, Deal]:
    """deals_for, keyed by variant id."""
    variants = list(variants)
    by_product = deals_for(db, {v.product.id: v.product for v in variants}.values())
    return {v.id: by_product[v.product_id] for v in variants if v.product_id in by_product}
