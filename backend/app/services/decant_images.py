"""Pictures of decant («распив») volumes: a decant variant shows the vial ticked on its size.

The pictures are made by `scripts/decant_images.py` and live in frontend/public/decants/<ml>.webp
(served as /decants/<ml>.webp; the app resolves it against the site, as for /bottles/). A decant
variant's own `photo_url` is what the product page and the app show when that volume is picked, so
`python -m app.cli attach-decant-images [--apply]` points every decant variant at the picture of
its volume. With a composites manifest (`scripts/decant_batch.py --upload` writes it) a product's
own composite (its full-size bottle beside the atomizers, the tick on that volume) is used when it
has one, else the generic picture. A volume with no picture is reported, never guessed.
A photo set by hand is left alone unless `force`. It can run again: variants that already point
there are unchanged.
"""

import json
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import InstrumentedAttribute, Session, joinedload

from app.config import BASE_DIR
from app.models import Product, ProductVariant

URL_PREFIX = "/decants/"
EXTENSION = ".webp"
# The name services/decant_composite.py gives the pictures it draws.
DRAWN = "/auto-"


class DecantsUnavailable(RuntimeError):
    """The variant model has no decant flag yet (the decants branch is not in this build)."""


@dataclass
class Plan:
    variant_id: int
    product: str
    volume_ml: int
    current: str | None
    target: str | None
    action: str  # set | unchanged | keep-custom | keep-drawn | no-image
    source: str = "generic"  # generic | composite


def default_dir() -> Path:
    return BASE_DIR.parent / "frontend" / "public" / "decants"


def url_for(volume_ml: int) -> str:
    return f"{URL_PREFIX}{volume_ml}{EXTENSION}"


def _flag() -> InstrumentedAttribute:
    flag = getattr(ProductVariant, "is_decant", None)
    if flag is None:
        raise DecantsUnavailable("ProductVariant.is_decant does not exist in this build")
    return flag


def load_manifest(path: Path) -> dict[int, dict[int, str]]:
    """product id -> {volume ml -> uploaded URL} for the products that have a composite."""
    raw = json.loads(path.read_text())
    return {
        int(pid): {int(ml): url for ml, url in entry["urls"].items()}
        for pid, entry in raw.items()
        if entry.get("status") == "ok" and entry.get("urls")
    }


def drawn(url: str | None) -> bool:
    """A product's own picture drawn by the server: decants/<product id>/auto-<hash>-<ml>.webp."""
    return bool(url) and DRAWN in url


def _ours(url: str | None) -> bool:
    return bool(url) and (url.startswith(URL_PREFIX) or "/decants/" in url)


def plan(
    db: Session,
    *,
    directory: Path | None = None,
    force: bool = False,
    flag: InstrumentedAttribute | None = None,
    composites: dict[int, dict[int, str]] | None = None,
    only: set[int] | None = None,
) -> list[Plan]:
    """What each decant variant's photo should become. Writes nothing."""
    directory = directory or default_dir()
    flag = flag if flag is not None else _flag()
    stmt = (
        select(ProductVariant)
        .where(flag.is_(True))
        .options(joinedload(ProductVariant.product).joinedload(Product.brand))
        .order_by(ProductVariant.id)
    )
    if only is not None:
        stmt = stmt.where(ProductVariant.product_id.in_(only))
    rows = db.scalars(stmt).all()
    out: list[Plan] = []
    for v in rows:
        name = f"{v.product.brand.name} {v.product.name}"
        own = (composites or {}).get(v.product_id, {}).get(v.volume_ml)
        source = "composite" if own else "generic"
        target = own or url_for(v.volume_ml)
        if not own and drawn(v.photo_url) and not force:
            # The server already drew this product's own picture (services/decant_composite.py)
            # and there is no VPS composite to put instead: the generic one would be a step back.
            action = "keep-drawn"
        elif not own and not (directory / f"{v.volume_ml}{EXTENSION}").is_file():
            action, target = "no-image", None
        elif v.photo_url == target:
            action = "unchanged"
        elif v.photo_url and not _ours(v.photo_url) and not force:
            action = "keep-custom"
        else:
            action = "set"
        out.append(Plan(v.id, name, v.volume_ml, v.photo_url, target, action, source))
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
