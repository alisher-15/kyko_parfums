from datetime import date
from typing import Literal

from pydantic import BaseModel, Field

from app.models import EventKind


class EventIn(BaseModel):
    kind: EventKind
    product_id: int | None = Field(default=None, ge=1)
    query: str | None = Field(default=None, max_length=200)
    results: int | None = Field(default=None, ge=0, le=1_000_000)


class EventsIn(BaseModel):
    """A batch from one device: the site or the app sends what piled up every few seconds."""

    # The device's own random id (lib/analytics.ts), never anything about the person.
    device: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    platform: Literal["web", "ios", "android"]
    events: list[EventIn] = Field(min_length=1, max_length=50)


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


class DayStat(BaseModel):
    day: date
    devices: int
    views: int


class AnalyticsOut(BaseModel):
    days: int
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
