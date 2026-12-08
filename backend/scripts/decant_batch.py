# ruff: noqa: E501
"""Decant pictures for the whole catalog: every perfume's first photo with the atomizers beside it.

    python scripts/decant_batch.py --out /tmp/decants --dry-run          # what would be made, nothing rendered
    python scripts/decant_batch.py --out /tmp/decants --sizes 3,5,10 [--only-changed] [--limit 20]
    python scripts/decant_batch.py --out /tmp/decants --upload           # also to R2 (needs R2_* env)

Reads the catalog from the public API (read-only, `--api`, default https://kyko.kz/api) and each
product's first photo (a /bottles/… path is read from frontend/public/bottles when it is there).
Catalog photos are already normalized (services/images.py: a bottle on pure white), so no
background-removal model is needed: the photo is multiplied onto the backdrop. A photo that is
NOT a lone bottle on white is not guessed at, it goes to the review list with the reason:
  no-photo, unreadable, small (< MIN_SIDE px), background (corners/edges not white), multiple
  (several separate objects: a box next to the bottle, a set), not-perfume (cosmetics/accessories).
Idempotent: a product is redone only when sha256(photo bytes + sizes + template) changes
(`--only-changed` skips the rest); state is in <out>/manifest.json, the report in <out>/report.md.
"""

import argparse
import hashlib
import io
import json
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

# Run from anywhere (a container's /repo/backend, a cron job): the script's own folder (decant_images)
# and backend/ (the `app` package, for the R2 upload) are put on the path, as `python -m` would.
_HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(_HERE), str(_HERE.parent)]
import decant_images as di  # noqa: E402

from app.services import storage  # noqa: E402

MIN_SIDE = 400  # a source photo smaller than this is too soft even at 1.5x
WHITE = 245  # edges must be at least this light
OBJECT = 250  # darker than this is "object" (pale glass included)
MIN_PART = 0.08  # a second object this big (share of the main one) means a set or a box
BOTTLES = Path(__file__).resolve().parents[2] / "frontend" / "public" / "bottles"


def fetch_bytes(url: str, tries: int = 4) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "kyko-decant-batch"})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except OSError:  # URLError, HTTPError (502 on a busy site), timeouts
            if attempt == tries - 1:
                raise
            time.sleep(1.5 * (attempt + 1))
    raise AssertionError("unreachable")


def fetch_json(url: str):
    return json.loads(fetch_bytes(url))


def catalog(api: str) -> list[dict]:
    out, page = [], 1
    while True:
        data = fetch_json(f"{api}/products?page_size=100&page={page}")
        out += data["items"]
        if len(out) >= data.get("total", 0) or not data["items"]:
            return out
        page += 1


def photo_bytes(url: str, site: str) -> bytes:
    # The catalog's own bottle photos (also when the API says they are in the bucket) are read from
    # the repository's copy: no download.
    if "/bottles/" in url:
        local = BOTTLES / url.rsplit("/bottles/", 1)[1]
        if local.is_file():
            return local.read_bytes()
    try:
        return fetch_bytes(url if url.startswith("http") else site + url)
    except OSError:
        # No direct access to the bucket from here (a sandbox): ask the site's image optimizer,
        # which serves the same picture. In production the bucket is read directly.
        from urllib.parse import quote

        return fetch_bytes(f"{site}/_next/image?url={quote(url, safe='')}&w=1080&q=75")


def check(im: Image.Image) -> str | None:
    """None when the photo is a lone bottle on white, else the reason it needs a human."""
    if min(im.size) < MIN_SIDE:
        return "small"
    g = im.convert("L")
    w, h = g.size
    edge = [g.getpixel((x, y)) for x in range(0, w, 7) for y in (0, h - 1)]
    edge += [g.getpixel((x, y)) for y in range(0, h, 7) for x in (0, w - 1)]
    if min(edge) < WHITE or sum(edge) / len(edge) < 250:
        return "background"
    small = g.resize((150, 150))
    px = small.load()
    seen = [[False] * 150 for _ in range(150)]
    areas = []
    for sy in range(150):
        for sx in range(150):
            if seen[sy][sx] or px[sx, sy] >= OBJECT:
                continue
            stack, n = [(sx, sy)], 0
            seen[sy][sx] = True
            while stack:
                x, y = stack.pop()
                n += 1
                for dx in (-3, -2, -1, 0, 1, 2, 3):
                    for dy in (-3, -2, -1, 0, 1, 2, 3):
                        a, b = x + dx, y + dy
                        if 0 <= a < 150 and 0 <= b < 150 and not seen[b][a] and px[a, b] < OBJECT:
                            seen[b][a] = True
                            stack.append((a, b))
            areas.append(n)
    if not areas:
        return "no-object"
    areas.sort(reverse=True)
    if len(areas) > 1 and areas[1] >= MIN_PART * areas[0]:
        return "multiple"
    return None


def upload_one(pid: str, digest: str, size: int, path: Path) -> str:
    return storage.save(f"decants/{pid}/{digest[:8]}-{size}.webp", path.read_bytes(), "image/webp")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--api", default="https://kyko.kz/api")
    p.add_argument("--site", default="https://kyko.kz")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--sizes", default="3,5,10")
    p.add_argument("--dry-run", action="store_true", help="analyse photos only, render nothing")
    p.add_argument(
        "--only-changed", action="store_true", help="skip products whose hash is unchanged"
    )
    p.add_argument("--limit", type=int, help="process at most this many products")
    p.add_argument("--upload", action="store_true", help="put the WebP files in R2 (decants/…)")
    p.add_argument("--all-kinds", action="store_true", help="not only kind=perfume")
    args = p.parse_args(argv)
    sizes = sorted({int(x) for x in args.sizes.split(",") if x.strip()})
    if args.upload and not storage.use_bucket():
        # Without R2_* the files would silently go to the local media folder and the manifest would
        # carry /media/… links: refuse instead.
        print("--upload needs the R2_* settings (deploy/vps/.env); none are set", file=sys.stderr)
        return 2
    args.out.mkdir(parents=True, exist_ok=True)
    manifest_path = args.out / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    tmpl = di.template_hash()

    products = catalog(args.api)
    from concurrent.futures import ThreadPoolExecutor

    def load(prod):
        url = prod.get("image_url")
        if not url or (prod.get("kind") != "perfume" and not args.all_kinds):
            return None
        try:
            return photo_bytes(url, args.site)
        except Exception:
            return b""

    with ThreadPoolExecutor(16) as pool:
        photos = list(pool.map(load, products))
    print(f"{len(products)} products, photos read", flush=True)
    stats: dict[str, int] = {}
    review: list[tuple[int, str, str]] = []
    timings: list[float] = []
    done = 0
    for prod, raw in zip(products, photos, strict=True):
        pid, name = str(prod["id"]), f"{prod['brand']['name']} {prod['name']}"
        if prod.get("kind") != "perfume" and not args.all_kinds:
            stats["not-perfume"] = stats.get("not-perfume", 0) + 1
            continue
        if args.limit is not None and done >= args.limit:
            break
        done += 1
        url = prod.get("image_url")
        if not url:
            reason, data = "no-photo", None
        else:
            try:
                data = raw
                im = Image.open(io.BytesIO(data))
                im.load()
                reason = check(im)
            except Exception:
                reason, data = "unreadable", None
        if reason:
            stats[reason] = stats.get(reason, 0) + 1
            review.append((prod["id"], name, reason))
            manifest[pid] = {"status": "skipped", "reason": reason, "name": name}
            continue
        digest = hashlib.sha256(
            data + tmpl.encode() + ",".join(map(str, sizes)).encode()
        ).hexdigest()[:16]
        old = manifest.get(pid, {})
        if args.only_changed and old.get("hash") == digest and old.get("status") == "ok":
            have = [args.out / "images" / pid / f"{v}.webp" for v in sizes]
            if args.upload and not old.get("urls") and all(f.is_file() for f in have):
                # Rendered earlier (a run that stopped before uploading): upload, don't redraw.
                old["urls"] = {
                    str(v): upload_one(pid, digest, v, f) for v, f in zip(sizes, have, strict=True)
                }
                manifest[pid] = old
                stats["uploaded-again"] = stats.get("uploaded-again", 0) + 1
            else:
                stats["unchanged"] = stats.get("unchanged", 0) + 1
            continue
        stats["ok"] = stats.get("ok", 0) + 1
        if args.dry_run:
            continue
        t0 = time.time()
        out = args.out / "images" / pid
        try:
            items = {f"{v}": di.scene(sizes, v, im) for v in sizes}
        except di.LayoutError as exc:  # e.g. the bottle's base is not on the vials' baseline
            stats["ok"] -= 1
            stats["layout"] = stats.get("layout", 0) + 1
            review.append((prod["id"], name, f"layout: {exc}"))
            manifest[pid] = {"status": "skipped", "reason": f"layout: {exc}", "name": name}
            continue
        di.render(items, out, png=False)
        timings.append((time.time() - t0) / len(sizes))
        entry = {
            "status": "ok",
            "hash": digest,
            "name": name,
            "baseline": "ok (<= 2px)",
            "files": {str(v): f"images/{pid}/{v}.webp" for v in sizes},
        }
        if args.upload:
            entry["urls"] = {str(v): upload_one(pid, digest, v, out / f"{v}.webp") for v in sizes}
        manifest[pid] = entry
        if len(timings) % 25 == 0:
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1))
    if not args.dry_run:
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1))
    lines = [
        f"# Decant composites ({'dry run' if args.dry_run else 'run'})",
        "",
        f"Template `{tmpl}`, sizes {sizes}",
        "",
    ]
    lines += [f"- {k}: {v}" for k, v in sorted(stats.items())]
    if timings:
        lines += [
            "",
            f"Render time per image: avg {sum(timings) / len(timings):.2f}s, max {max(timings):.2f}s over {len(timings)} products",
        ]
    lines += ["", "## Review list", ""] + [f"- #{i} {n}: {r}" for i, n, r in review]
    (args.out / "report.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines[:12]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
