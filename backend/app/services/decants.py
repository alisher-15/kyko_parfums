"""Pictures of decant («распив») volumes: a decant variant shows the vial ticked on its size.

The pictures are made by `scripts/decant_images.py` and live in frontend/public/decants/<ml>.webp
(served as /decants/<ml>.webp; the app resolves it against the site, as for /bottles/). A decant
variant's own `photo_url` is what the product page and the app show when that volume is picked, so
`python -m app.cli attach-decant-images [--apply]` points every decant variant at the picture of
its volume. A volume with no picture is reported, never guessed. A photo someone set by hand is left
alone unless `force`. It can run again: variants that already point there are unchanged.
"""

from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import InstrumentedAttribute, Session, joinedload

from app.config import BASE_DIR
from app.models import Product, ProductVariant

URL_PREFIX = "/decants/"
EXTENSION = ".webp"


class DecantsUnavailable(RuntimeError):
    """The variant model has no decant flag yet (the decants branch is not in this build)."""


@dataclass
class Plan:
    variant_id: int
    product: str
    volume_ml: int
    current: str | None
    target: str | None
    action: str  # set | unchanged | keep-custom | no-image


def default_dir() -> Path:
    return BASE_DIR.parent / "frontend" / "public" / "decants"


def url_for(volume_ml: int) -> str:
    return f"{URL_PREFIX}{volume_ml}{EXTENSION}"


def _flag() -> InstrumentedAttribute:
    flag = getattr(ProductVariant, "is_decant", None)
    if flag is None:
        raise DecantsUnavailable("ProductVariant.is_decant does not exist in this build")
    return flag


def plan(
    db: Session,
    *,
    directory: Path | None = None,
    force: bool = False,
    flag: InstrumentedAttribute | None = None,
) -> list[Plan]:
    """What each decant variant's photo should become. Writes nothing."""
    directory = directory or default_dir()
    flag = flag if flag is not None else _flag()
    rows = db.scalars(
        select(ProductVariant)
        .where(flag.is_(True))
        .options(joinedload(ProductVariant.product).joinedload(Product.brand))
        .order_by(ProductVariant.id)
    ).all()
    out: list[Plan] = []
    for v in rows:
        name = f"{v.product.brand.name} {v.product.name}"
        target = url_for(v.volume_ml)
        if not (directory / f"{v.volume_ml}{EXTENSION}").is_file():
            action, target = "no-image", None
        elif v.photo_url == target:
            action = "unchanged"
        elif v.photo_url and not v.photo_url.startswith(URL_PREFIX) and not force:
            action = "keep-custom"
        else:
            action = "set"
        out.append(Plan(v.id, name, v.volume_ml, v.photo_url, target, action))
    return out


def apply(db: Session, plans: list[Plan]) -> int:
    """Write the planned links; returns how many variants changed. The caller commits."""
    changed = 0
    for p in plans:
        if p.action == "set":
            variant = db.get(ProductVariant, p.variant_id)
            variant.photo_url = p.target
            changed += 1
    return changed
