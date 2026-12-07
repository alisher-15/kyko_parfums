from datetime import datetime

from pydantic import BaseModel, EmailStr, Field, field_validator

from app.models import (
    OrderChannel,
    OrderEventKind,
    OrderStatus,
    PaymentMethod,
    PriceTier,
    PricingMode,
    UserRole,
)
from app.schemas.analytics import Clipped32, Clipped100, PlatformOrNone
from app.schemas.common import Money, ORMModel


class CartItemIn(BaseModel):
    variant_id: int
    quantity: int = Field(ge=1, le=10_000)


class QuoteIn(BaseModel):
    items: list[CartItemIn] = Field(max_length=200)


class QuoteLineOut(BaseModel):
    variant_id: int
    product_id: int
    product_name: str
    brand_name: str
    volume_ml: int | None
    option: str = ""
    is_tester: bool = False
    is_decant: bool = False
    image_url: str | None
    quantity: int
    price_tier: PriceTier
    unit_price: Money
    retail_unit_price: Money
    line_total: Money
    # The promotion that set unit_price.
    promotion_title: str | None = None


class TierHintOut(BaseModel):
    tier: PriceTier
    missing_amount: Money | None = None
    variant_id: int | None = None
    missing_qty: int | None = None


class QuoteOut(BaseModel):
    mode: PricingMode
    lines: list[QuoteLineOut]
    # Variants from the cart that no longer exist / are hidden.
    unavailable_variant_ids: list[int]
    total: Money
    retail_total: Money
    savings: Money
    price_tier: PriceTier | None
    hints: list[TierHintOut]
    can_checkout: bool
    # Upsell: what this cart would cost at the next price level.
    next_tier: PriceTier | None = None
    next_tier_total: Money | None = None


class CheckoutIn(BaseModel):
    items: list[CartItemIn] = Field(min_length=1, max_length=200)
    contact_name: str = Field(min_length=1, max_length=255)
    contact_phone: str = Field(min_length=3, max_length=64)
    contact_email: EmailStr | None = None
    delivery_city: str = Field(min_length=1, max_length=128)
    delivery_address: str = Field(min_length=1, max_length=2000)
    comment: str | None = Field(default=None, max_length=2000)
    # Made by the site or app for this checkout: a retry with it returns the order it placed.
    request_key: str | None = Field(default=None, min_length=8, max_length=64)
    # Where the order came from, for «Аналитика»: the site or the app's platform, the app's
    # version, and on the site the visit's first touch (utm_* of the link, else the referring
    # host). Cut to fit or left out when odd, never a reason to refuse an order.
    platform: PlatformOrNone = None
    app_version: Clipped32 = None
    source: Clipped100 = None
    medium: Clipped100 = None
    campaign: Clipped100 = None

    @field_validator("items")
    @classmethod
    def unique_variants(cls, v: list[CartItemIn]) -> list[CartItemIn]:
        ids = [i.variant_id for i in v]
        if len(ids) != len(set(ids)):
            raise ValueError("Один и тот же вариант товара указан несколько раз")
        return v


class OrderItemOut(ORMModel):
    id: int
    variant_id: int | None
    product_id: int | None
    brand_name: str
    product_name: str
    volume_ml: int | None
    option: str = ""
    is_tester: bool = False
    is_decant: bool = False
    quantity: int
    original_quantity: int
    returned_quantity: int
    list_price: Money
    discount_percent: float
    price_applied: Money
    price_tier: PriceTier
    line_total: Money
    # The promotion the price came from (discount_percent is its discount).
    promotion_title: str | None = None


class OrderReturnItemOut(ORMModel):
    order_item_id: int
    product_label: str
    quantity: int
    restock: bool
    amount: Money


class OrderReturnOut(ORMModel):
    id: int
    created_at: datetime
    refund_amount: Money
    refund_method: PaymentMethod | None
    reason: str | None
    items: list[OrderReturnItemOut]


class OrderEventOut(ORMModel):
    kind: OrderEventKind
    message: str
    created_at: datetime


class OrderOut(ORMModel):
    id: int
    channel: OrderChannel
    status: OrderStatus
    total_amount: Money
    discount_total: Money
    customer_role: UserRole
    payment_method: PaymentMethod | None
    contact_name: str | None
    contact_phone: str | None
    contact_email: str | None
    delivery_city: str | None
    delivery_address: str | None
    comment: str | None
    created_at: datetime
    updated_at: datetime
    items: list[OrderItemOut]
    returned_amount: Money
    net_total: Money
    fully_returned: bool
    returns: list[OrderReturnOut]
    events: list[OrderEventOut]


class PlacedOrderOut(OrderOut):
    # A guest's order: the secret of their link /orders/{id}?key=… (None with an account).
    guest_key: str | None = None


class GuestOrderKey(BaseModel):
    id: int
    key: str = Field(max_length=64)


class ClaimOrdersIn(BaseModel):
    # The guest orders this device placed before signing in: the id and the key of each link.
    orders: list[GuestOrderKey] = Field(max_length=50)


class ClaimOrdersOut(BaseModel):
    # The orders that now belong to the signed-in account.
    claimed: list[int]


class OrderBrief(ORMModel):
    id: int
    channel: OrderChannel
    status: OrderStatus
    total_amount: Money
    returned_amount: Money
    created_at: datetime
    items_count: int
