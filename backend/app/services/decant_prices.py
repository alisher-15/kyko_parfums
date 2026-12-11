"""Decant prices from the bottle: «₸ за мл» × the decant's ml, rounded up like the shop's prices.

The suggestion takes the product's largest priced bottle shown on the site (not a tester, not a
decant): its retail price per ml times a multiplier (1.5 by default: a decant costs more per ml
than the bottle), rounded up to whole tenge (the card shows and sends that «₸ за мл», so the card
and the bulk page agree). A price that comes out 0 ₸ or too big for the column is a problem, never
written. Setting the prices of a product's decants can also tick them «На сайте» in the same
transaction. Only the retail price is set; a wholesale or bulk price above the new retail price
is refused (the caller names the product), never lowered silently.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_CEILING, Decimal

from app.models import Product, ProductVariant
from app.schemas.admin import check_price_order
from app.services import markups
from app.services.suppliers import round_up

MULTIPLIER = Decimal("1.5")
NO_BOTTLE = "нет флакона с ценой на сайте"
NO_DECANTS = "нет распивов"
ZERO = "цена распива вышла 0 ₸"
TOO_BIG = "цена распива слишком большая"
# The price columns are Numeric(12, 2).
MAX_PRICE = Decimal("9999999999")


def bottle_of(product: Product) -> ProductVariant | None:
    """The largest priced bottle shown on the site: what a decant's price per ml is taken from (a
    hidden or discontinued bottle's old price never is)."""
    bottles = [
        v
        for v in product.variants
        if not v.is_decant
        and not v.is_tester
        and v.is_active
        and v.volume_ml
        and v.retail_price > 0
    ]
    return max(bottles, key=lambda v: (v.volume_ml, v.retail_price), default=None)


def decants_of(product: Product) -> list[ProductVariant]:
    return sorted(
        (v for v in product.variants if v.is_decant and v.volume_ml),
        key=lambda v: (v.volume_ml, v.option),
    )


def per_ml_of(bottle: ProductVariant, multiplier: Decimal) -> Decimal:
    """«₸ за мл» in whole tenge, rounded up (the card's `suggestedPerMl`)."""
    per_ml = bottle.retail_price / bottle.volume_ml * multiplier
    return per_ml.to_integral_value(rounding=ROUND_CEILING)


def price_for(per_ml: Decimal, ml: int) -> Decimal:
    return round_up(per_ml * ml)


def bad_price(price: Decimal) -> str | None:
    """A computed price that must not be written: 0 ₸ (a tiny «₸ за мл») or past the column."""
    if price <= 0:
        return ZERO
    if price > MAX_PRICE:
        return TOO_BIG
    return None


@dataclass
class Plan:
    """What one product's decants would cost; `problem` when nothing can be set."""

    product: Product
    bottle: ProductVariant | None = None
    per_ml: Decimal | None = None
    prices: dict[int, Decimal] = field(default_factory=dict)  # variant id → new retail price
    problem: str | None = None


def plan_by_multiplier(product: Product, multiplier: Decimal) -> Plan:
    plan = Plan(product=product)
    decants = decants_of(product)
    if not decants:
        plan.problem = NO_DECANTS
        return plan
    plan.bottle = bottle_of(product)
    if plan.bottle is None:
        plan.problem = NO_BOTTLE
        return plan
    plan.per_ml = per_ml_of(plan.bottle, multiplier)
    plan.prices = {v.id: price_for(plan.per_ml, v.volume_ml) for v in decants}
    plan.problem = next((p for p in map(bad_price, plan.prices.values()) if p), None) or conflict(
        decants, plan.prices
    )
    return plan


def conflict(decants: list[ProductVariant], prices: dict[int, Decimal]) -> str | None:
    """A wholesale or bulk price above the new retail one: the owner fixes it by hand."""
    for v in decants:
        if v.id not in prices:
            continue
        try:
            check_price_order(prices[v.id], v.wholesale_price, v.bulk_price)
        except ValueError:
            return f"оптовая цена распива {v.volume_ml} мл выше новой розничной"
    return None


def apply(product: Product, prices: dict[int, Decimal], show: bool) -> int:
    """Sets the decants' retail prices (and ticks them «На сайте» with `show`). The caller has
    labelled the price history and commits. Returns how many decants changed."""
    changed = 0
    for v in decants_of(product):
        if v.id not in prices:
            continue
        price = prices[v.id]
        touched = False
        if v.retail_price != price:
            v.retail_price = price
            markups.remember(v)
            touched = True
        if show and not v.is_active:
            v.is_active = True
            touched = True
        changed += touched
    return changed
