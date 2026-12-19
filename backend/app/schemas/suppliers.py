from datetime import datetime

from pydantic import BaseModel, Field

from app.models import PriceFormat
from app.schemas.common import Money


class PriceListOut(BaseModel):
    id: int
    file_name: str
    uploaded_at: datetime
    user_email: str | None = None
    lines: int
    matched: int
    unmatched: int


class SupplierOut(BaseModel):
    id: int
    name: str
    is_main: bool
    price_format: PriceFormat
    # Volumes with a price from this supplier; lines linked to a volume; lines «не наш товар».
    prices: int = 0
    links: int = 0
    ignored: int = 0
    last_list: PriceListOut | None = None


class SupplierIn(BaseModel):
    """A new supplier: never the main one (that stays Канат, migration 0017)."""

    name: str = Field(min_length=1, max_length=64)
    price_format: PriceFormat


class SupplierUpdate(BaseModel):
    """A new name or price list format; which supplier is main is not changed here."""

    name: str | None = Field(default=None, min_length=1, max_length=64)
    price_format: PriceFormat | None = None


class IgnoredLineOut(BaseModel):
    """A price list line marked «не наш товар»."""

    line: str
    created_at: datetime


class UnmatchedLine(BaseModel):
    row: int
    line: str
    price: Money
    barcode: str | None = None


class UnreadableLine(BaseModel):
    row: int
    line: str
    # What the price cell said.
    value: str


class SuspiciousLine(BaseModel):
    variant_id: int
    product_id: int
    label: str
    line: str
    cost_old: Money | None
    cost_new: Money
    reason: str


class PriceChangeLine(BaseModel):
    variant_id: int
    product_id: int
    label: str
    line: str
    supplier_old: Money | None
    supplier_new: Money
    cost_old: Money | None
    cost_new: Money | None
    retail_old: Money
    retail_new: Money
    wholesale_old: Money | None
    wholesale_new: Money | None
    bulk_old: Money | None
    bulk_new: Money | None


class PriceListReport(BaseModel):
    dry_run: bool
    # Lines with a price; matched to a volume (of them by barcode); «не наш товар»; lines naming
    # a volume another line of the list already named (the higher price is taken).
    lines: int
    matched: int
    by_barcode: int
    ignored: int
    duplicates: int
    unmatched: list[UnmatchedLine]
    # The supplier's price: volumes that got one for the first time, went up, went down.
    supplier_new: int
    supplier_up: int
    supplier_down: int
    # The cost of the volume: up, down.
    cost_up: int
    cost_down: int
    # Volumes whose prices go up; whose cost went down while the prices stay; whose first cost
    # makes them remember the markups of their prices.
    prices_raised: int
    prices_kept: int
    remembered: int
    # Another supplier's list before the main supplier's first one: costs are left as they are.
    waiting_for_main: bool = False
    # Price changes first, then the largest cost changes; at most CHANGES_LIMIT.
    changes: list[PriceChangeLine]
    # Lines whose price cell has something that is not a price: left out.
    unreadable: list[UnreadableLine] = []
    # Lines whose cost looks wrong (more than doubled or halved, or a first cost far from the
    # retail price): the supplier's price is stored, the cost and prices are not changed.
    suspicious: list[SuspiciousLine] = []
    # Volumes whose cost went up while their prices could not follow by the markups.
    prices_not_raised: int = 0


class LinkIn(BaseModel):
    line: str = Field(min_length=1, max_length=512)
    # None: the line is «не наш товар».
    variant_id: int | None = None


class LinkOut(BaseModel):
    line: str
    variant_id: int | None


class LinkProblem(BaseModel):
    row: int
    line: str
    error: str


class LinksReport(BaseModel):
    dry_run: bool
    rows: int
    linked: int
    ignored: int
    problems: list[LinkProblem]


class VariantSupplierPrice(BaseModel):
    variant_id: int
    supplier_id: int
    supplier: str
    is_main: bool
    price: Money
    price_usd: Money | None
    line: str
    updated_at: datetime
    # The price comes from the supplier's latest price list (otherwise the line was not in it).
    latest: bool


# ---------- A product card made from a price list line ----------


class CardDraftIn(BaseModel):
    line: str = Field(min_length=1, max_length=512)
    barcode: str | None = Field(default=None, max_length=64)


class SimilarVariantOut(BaseModel):
    variant_id: int
    label: str


class SimilarProductOut(BaseModel):
    product_id: int
    label: str
    volumes: list[str] = []
    # The same volumes with their ids: «Привязать к нему» links the line to one.
    variants: list[SimilarVariantOut] = []


class CardDraftOut(BaseModel):
    brand: str
    brand_id: int | None = None
    name: str
    type: str | None = None
    gender: str | None = None
    volume_ml: int | None = None
    tester: bool = False
    barcode: str | None = None
    # The site already has the product the line names (a volume is added to it).
    product: SimilarProductOut | None = None
    # …and already has this very volume: link the line to it instead of creating.
    variant_id: int | None = None
    variant_label: str | None = None
    barcode_owner: str | None = None
    similar: list[SimilarProductOut] = []


class CardPhotoIn(BaseModel):
    # A suggestion's photo (allowed hosts only), taken into the shop for an existing product.
    image_url: str = Field(min_length=1, max_length=1024)


class NewCardIn(BaseModel):
    # With a supplier and a line the new volume is linked to the line.
    supplier_id: int | None = None
    line: str | None = Field(default=None, max_length=512)
    brand: str = Field(min_length=1, max_length=255)
    name: str = Field(min_length=1, max_length=255)
    type: str | None = Field(default=None, max_length=32)
    gender: str | None = None
    category_id: int | None = None
    volume_ml: int | None = Field(default=None, gt=0, le=100_000)
    option: str = Field(default="", max_length=64)
    tester: bool = False
    barcode: str | None = Field(default=None, max_length=64)
    # Left empty: the card is made hidden and priced later.
    retail_price: Money | None = Field(default=None, ge=0)
    # Optional, only with a retail price; remembered like prices typed in the product card.
    wholesale_price: Money | None = Field(default=None, ge=0)
    bulk_price: Money | None = Field(default=None, ge=0)
    # From a suggested card (POST /cards/suggest): the fragrance's photo, taken into the shop's
    # storage at creation, and the facts in the shop's words. They fill a new product, and only
    # the empty fields of a product the site has.
    image_url: str | None = Field(default=None, max_length=1024)
    description: str | None = Field(default=None, max_length=4000)
    top_notes: str | None = Field(default=None, max_length=1000)
    mid_notes: str | None = Field(default=None, max_length=1000)
    base_notes: str | None = Field(default=None, max_length=1000)
    group: str | None = Field(default=None, max_length=128)


class NewCardOut(BaseModel):
    product_id: int
    variant_id: int
    label: str
    product_created: bool
    brand_created: bool
    # The photo could not be taken: the card was made without it (why, for the owner).
    photo_note: str | None = None


class CardSuggestIn(BaseModel):
    line: str = Field(min_length=1, max_length=512)
    barcode: str | None = Field(default=None, max_length=64)
    # The form's fields, when the owner corrected them: looked for instead of the line.
    brand: str | None = Field(default=None, max_length=255)
    name: str | None = Field(default=None, max_length=255)
    type: str | None = Field(default=None, max_length=32)


class CardSourceIn(BaseModel):
    # A fragrance the owner picked from the suggestions, or a pasted Parfumo/Fragrantica link.
    url: str = Field(min_length=1, max_length=1024)
    barcode: str | None = Field(default=None, max_length=64)
    # With a Fragrantica link: the Parfumo page (one of its ``matches``) to take the notes from.
    facts_url: str | None = Field(default=None, max_length=1024)


class FragranceCandidateOut(BaseModel):
    url: str
    brand: str
    name: str
    score: float
    confidence: str  # high / medium / low


class SuggestedCardOut(BaseModel):
    url: str
    source: str  # parfumo / fragrantica
    brand: str
    name: str
    type: str | None = None
    gender: str | None = None
    year: int | None = None
    image_url: str | None = None
    top_notes: str = ""
    mid_notes: str = ""
    base_notes: str = ""
    group: str | None = None
    description: str = ""
    accords: list[str] = []
    barcode_match: bool = False
    # A Fragrantica link: where its notes come from (the same fragrance on Parfumo), why there
    # are none, and the likely Parfumo fragrances to pick from when the match is not sure.
    facts_url: str | None = None
    facts_name: str | None = None
    facts_note: str | None = None
    matches: list[FragranceCandidateOut] = []


class CardSuggestionOut(BaseModel):
    # False: the server is set to never ask a fragrance database (FRAGRANCE_SOURCE_URL empty).
    enabled: bool
    candidates: list[FragranceCandidateOut] = []
    card: SuggestedCardOut | None = None
    error: str | None = None
