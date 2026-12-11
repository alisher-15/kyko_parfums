import re
from datetime import date
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, Field

from app.schemas.common import Money


def _clip(limit: int):
    """A free-text fact of an event or an order (a utm_* value, an app version) is cut to fit,
    never a reason to refuse: statistics and checkout must not fail over it."""

    def clip(value: Any) -> str | None:
        if not isinstance(value, str | int | float) or isinstance(value, bool):
            return None
        text = re.sub(r"\s+", " ", str(value)).strip()[:limit].strip()
        return text or None

    return BeforeValidator(clip)


Clipped32 = Annotated[str | None, _clip(32)]
Clipped100 = Annotated[str | None, _clip(100)]


def _platform(value: Any) -> str | None:
    return value if value in ("web", "ios", "android") else None


# "web", "ios" or "android"; anything else is not known (None).
PlatformOrNone = Annotated[str | None, BeforeValidator(_platform)]


class EventIn(BaseModel):
    """One event of a batch. Each is checked on its own (services/analytics.record): one that
    doesn't fit, or a kind this server doesn't know yet (an app updated over the air first), is
    dropped, and the others of the batch are kept."""

    kind: str = Field(max_length=32)
    product_id: int | None = Field(default=None, ge=1)
    query: str | None = Field(default=None, max_length=200)
    results: int | None = Field(default=None, ge=0, le=1_000_000)
    # session_start: the visit's first touch on the site (utm_source / utm_medium / utm_campaign
    # of the link it came by, and the referring site's host).
    source: Clipped100 = None
    medium: Clipped100 = None
    campaign: Clipped100 = None
    referrer: Clipped100 = None
    # whatsapp_click: the page or screen the button was on ("home", "product", "catalog", …).
    context: Clipped32 = None


class EventsIn(BaseModel):
    """A batch from one device: the site or the app sends what piled up every few seconds."""

    # The device's own random id (lib/analytics.ts), never anything about the person.
    device: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    platform: Literal["web", "ios", "android"]
    # The app's version (app.json); the site sends none.
    app_version: Clipped32 = None
    # Checked one by one (EventIn), so one odd event never loses the batch.
    events: list[dict[str, Any]] = Field(min_length=1, max_length=50)


class ProductStat(BaseModel):
    product_id: int
    brand: str
    name: str
    views: int
    # Different devices that opened it: people rather than clicks.
    devices: int
    carts: int
    # Units of it in online orders of the period (not cancelled).
    ordered: int


class SearchStat(BaseModel):
    query: str
    searches: int
    devices: int
    # What the latest such search found.
    results: int


class PlatformStat(BaseModel):
    platform: str
    devices: int


class PlatformOrders(BaseModel):
    # None: placed before orders kept their platform, or by an app too old to say.
    platform: str | None
    orders: int


class SourceStat(BaseModel):
    # utm_source of the link, else the referring site's host; None: typed in or a bookmark.
    source: str | None
    sessions: int
    # Online orders placed on the site in the period with this source (not cancelled).
    orders: int


class ContextStat(BaseModel):
    # Where the WhatsApp button was tapped: "home", "product", "catalog", …
    context: str | None
    clicks: int


class DayStat(BaseModel):
    day: date
    devices: int
    views: int
    sessions: int = 0


class AnalyticsOut(BaseModel):
    days: int
    # Different devices that sent anything (a visit, a view, a search, …).
    devices: int
    views: int
    searches: int
    carts: int
    # Online orders placed in the period, not cancelled (from the orders themselves).
    orders: int
    platforms: list[PlatformStat]
    daily: list[DayStat]
    top_products: list[ProductStat]
    top_searches: list[SearchStat]
    # Searches that found nothing: what to stock.
    not_found: list[SearchStat]
    # Visits: the site after 30 minutes without a page, the app's start or return after 30 min.
    sessions: int = 0
    # Taps on the floating WhatsApp button, where orders are agreed.
    whatsapp_clicks: int = 0
    whatsapp_contexts: list[ContextStat] = []
    # The online orders above by where they were placed.
    orders_by_platform: list[PlatformOrders] = []
    # Where the site's visits came from, with the site's orders of each source.
    sources: list[SourceStat] = []


class SalesProduct(BaseModel):
    product_id: int | None
    brand: str
    name: str
    units: int
    revenue: Money
    # Over the units whose cost is known; None when no unit's cost is.
    gross_profit: Money | None = None


class SalesBrand(BaseModel):
    brand: str
    units: int
    revenue: Money


class SalesPayment(BaseModel):
    # None: not recorded (online orders are paid as agreed in WhatsApp).
    method: str | None
    orders: int
    revenue: Money


class SalesChannel(BaseModel):
    # "site", "app" or "store".
    channel: Literal["site", "app", "store"]
    orders: int
    revenue: Money


class SalesOut(BaseModel):
    """«Продажи» in «Аналитика»: orders placed in the period, not cancelled, net of returns."""

    days: int
    revenue: Money
    orders: int
    average_check: Money
    gross_profit: Money
    # The revenue of the units with a known cost (the margin is gross_profit / this).
    costed_revenue: Money
    top_by_revenue: list[SalesProduct]
    top_by_profit: list[SalesProduct]
    by_brand: list[SalesBrand]
    by_payment: list[SalesPayment]
    by_channel: list[SalesChannel]
