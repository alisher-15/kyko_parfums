"""The bottle photos that came with the code (frontend/public/bottles), moved to the bucket.

With R2 set, `python -m app.cli photos-to-r2` uploads them under bottles/ with the same names and
points the catalog at them, so every photo of the shop is in one place. An Excel file that still
says /bottles/<name> is read as the bucket's copy (``bucket_url``): old exports keep their photos.
"""

from pathlib import Path

from sqlalchemy import func, literal, select, update
from sqlalchemy.orm import Session, selectinload

from app.config import BASE_DIR, get_settings
from app.models import Product, ProductVariant
from app.services import storage

LOCAL_PREFIX = "/bottles/"
KEY_PREFIX = "bottles/"
CONTENT_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}


def default_dir() -> Path:
    """frontend/public/bottles: next to backend/ in the repository and in the all-in-one image."""
    return BASE_DIR.parent / "frontend" / "public" / "bottles"


def _bucket_base() -> str:
    return f"{get_settings().r2_public_url.rstrip('/')}/{KEY_PREFIX}"


def bucket_url(url: str | None) -> str | None:
    """A /bottles/<name> link as the bucket's copy when the bucket is set; anything else as is."""
    if url and url.startswith(LOCAL_PREFIX) and storage.use_bucket():
        return _bucket_base() + url[len(LOCAL_PREFIX) :]
    return url


def upload(directory: Path) -> int:
    """Put every photo of the folder into the bucket under bottles/; returns how many were
    uploaded. A file the bucket already has with the same size is skipped (one listing up front),
    so running it again after adding a few photos takes seconds, not minutes."""
    have = storage.sizes(KEY_PREFIX)
    count = 0
    skipped = 0
    for path in sorted(directory.iterdir()):
        content_type = CONTENT_TYPES.get(path.suffix.lower())
        if not path.is_file() or content_type is None:
            continue
        if have.get(KEY_PREFIX + path.name) == path.stat().st_size:
            skipped += 1
            continue
        storage.save(KEY_PREFIX + path.name, path.read_bytes(), content_type)
        count += 1
        if count % 100 == 0:
            print(f"… {count}", flush=True)
    if skipped:
        print(f"{skipped} already in the bucket, skipped", flush=True)
    return count


def relink(db: Session) -> int:
    """Point products and volumes at the bucket's copies; returns how many links changed.
    The caller commits. Links already in the bucket are left alone, so it can run again."""
    base = _bucket_base()
    changed = 0
    for model, column in ((Product, Product.image_url), (ProductVariant, ProductVariant.photo_url)):
        rest = func.substr(column, len(LOCAL_PREFIX) + 1)
        result = db.execute(
            update(model)
            .where(column.startswith(LOCAL_PREFIX))
            .values({column.key: literal(base) + rest})
        )
        changed += result.rowcount
    return changed


def load_manifest(path: Path) -> list[dict]:
    """A list of {"id": product id, "file": name in the bottles folder}."""
    import json

    return json.loads(path.read_text(encoding="utf-8"))


def _fold(text: str) -> str:
    """«Althaïr» and «ALTHAIR» alike: accents off, case off, only letters and digits."""
    import re
    import unicodedata

    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", plain.casefold())


def _find(db: Session, entry: dict) -> tuple[Product | None, str]:
    """The entry's product: by ``id``, else the one product of ``brand`` + ``name`` (folded)."""
    if entry.get("id") is not None:
        return db.get(Product, entry["id"]), "no product"
    want = (_fold(entry["brand"]), _fold(entry["name"]))
    found = [
        p
        for p in db.scalars(select(Product).options(selectinload(Product.brand)))
        if (_fold(p.brand.name), _fold(p.name)) == want
    ]
    if len(found) == 1:
        return found[0], ""
    return None, "ambiguous" if found else "no product"


def attach_missing(
    db: Session, entries: list[dict], directory: Path | None = None
) -> list[tuple[str, str, str]]:
    """Give each listed product the bottle photo of its entry, only when it has no photo yet.

    An entry is {"id", "file"} or {"brand", "name", "file"} (the name as the shop has it, case
    and accents ignored; two products by that name are skipped as ``ambiguous``). Returns
    (product, action, detail) per entry: ``set`` (the link was written), ``has photo`` (a photo
    set by hand or an earlier run is kept), ``no product``, ``ambiguous``, ``no file``. The caller
    commits. The link is the bucket's copy when the bucket is set, else /bottles/<file>.
    """
    folder = directory or default_dir()
    result: list[tuple[str, str, str]] = []
    for entry in entries:
        product, problem = _find(db, entry)
        name = entry["file"]
        label = (
            f"#{entry['id']}"
            if entry.get("id") is not None
            else f"{entry['brand']} {entry['name']}"
        )
        if product is None:
            result.append((label, problem or "no product", name))
        elif not (folder / name).is_file():
            result.append((label, "no file", name))
        elif product.image_url:
            result.append((label, "has photo", product.image_url))
        else:
            product.image_url = bucket_url(LOCAL_PREFIX + name)
            result.append((label, "set", product.image_url))
    return result
