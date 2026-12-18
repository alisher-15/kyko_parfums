from pydantic import BaseModel, Field, field_validator

from app.schemas.common import Money


class OrderLineOut(BaseModel):
    variant_id: int
    product_id: int
    label: str
    sku: str | None = None
    barcode: str | None = None
    stock: int
    # Suggested: the minus covered, or up to the target.
    quantity: int
    # This supplier's price and how its price list names the volume, when known.
    price: Money | None = None
    line: str | None = None
    # Units already in draft receipts (ordered, not arrived): taken off `quantity`.
    in_drafts: int = 0


class OtherSupplierLines(BaseModel):
    supplier_id: int
    supplier: str
    lines: int


class SupplierOrderOut(BaseModel):
    supplier_id: int
    supplier: str
    is_main: bool
    target: int
    # Volumes to order here: the main supplier's where it has a price, else the cheapest other.
    lines: list[OrderLineOut]
    # Volumes no supplier has a price for: listed on the main supplier's page only (with no
    # main supplier, on every page).
    no_price: list[OrderLineOut]
    # How many of those are listed on the main supplier's page instead of this one.
    no_price_elsewhere: int = 0
    main_supplier_id: int | None = None
    main_supplier: str | None = None
    # How many lines go to the other suppliers' orders.
    elsewhere: list[OtherSupplierLines] = []


class OrderItemIn(BaseModel):
    variant_id: int
    quantity: int = Field(ge=1, le=100_000)


class OrderReceiptIn(BaseModel):
    items: list[OrderItemIn] = Field(min_length=1, max_length=2000)
    # The supplier's invoice number, if it is known already.
    number: str | None = Field(default=None, max_length=64)

    @field_validator("number", mode="before")
    @classmethod
    def _blank(cls, v):
        if isinstance(v, str):
            v = v.strip()
            return v or None
        return v
