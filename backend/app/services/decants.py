"""Decants («распивы»): a few ml of a perfume sold apart, a variant like a tester
(ProductVariant.is_decant). They can be filled in before the shop shows them: customers see
decants only while `PricingSettings.show_decants` is on, and the server refuses to sell a hidden
one. The till and the admin panel always see them."""

from sqlalchemy import ColumnElement
from sqlalchemy.orm import Session

from app.models import ProductVariant
from app.services.settings import get_pricing_settings


def shown(db: Session) -> bool:
    return get_pricing_settings(db).show_decants


def customer_visible(db: Session) -> ColumnElement[bool]:
    """The variants customers can see and buy: active, and decants only while they are shown."""
    if shown(db):
        return ProductVariant.is_active
    return ProductVariant.is_active & ~ProductVariant.is_decant


def visible_variants(db: Session, variants) -> list:
    """The same filter for variants already loaded in Python."""
    show = shown(db)
    return [v for v in variants if v.is_active and (show or not v.is_decant)]
