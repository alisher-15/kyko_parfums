"""The home page constructor (services/home.py)."""

from datetime import date

from pydantic import BaseModel, Field, field_validator, model_validator

from app.models import HomeAudience


def _blank_to_none(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


class HomeBlockPublic(BaseModel):
    key: str
    # null: the client's own words for the block.
    title: str | None
    subtitle: str | None


class HomeOut(BaseModel):
    """The blocks this viewer's home page shows today, in order."""

    blocks: list[HomeBlockPublic]


class HomeBlockIn(BaseModel):
    key: str = Field(max_length=32)
    hidden: bool = False
    # Empty: the block's own words. Ignored for a block without a heading.
    title: str | None = Field(default=None, max_length=120)
    subtitle: str | None = Field(default=None, max_length=200)
    # Inclusive, in the shop's time zone; null = from now on / with no end.
    starts_on: date | None = None
    ends_on: date | None = None
    audience: HomeAudience = HomeAudience.all

    _blank = field_validator("title", "subtitle", mode="before")(_blank_to_none)

    @model_validator(mode="after")
    def check(self):
        if self.starts_on and self.ends_on and self.ends_on < self.starts_on:
            raise ValueError("Блок не может закончиться раньше, чем начнётся")
        return self


class HomeBlocksIn(BaseModel):
    # Every block, in the new order.
    blocks: list[HomeBlockIn] = Field(max_length=100)


class HomeBlockAdmin(BaseModel):
    key: str
    position: int
    hidden: bool
    title: str | None
    subtitle: str | None
    starts_on: date | None
    ends_on: date | None
    audience: HomeAudience
    # The block's own words: the placeholder of the fields, and its name in the list.
    default_title: str
    default_subtitle: str | None
    # False: no heading (banners, the trust row), so no words to change.
    titled: bool
