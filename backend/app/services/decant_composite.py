"""A product's own decant pictures, drawn by the server with Pillow the moment a card has a photo.

`scripts/decant_images.py` draws the same picture as SVG and renders it with Chromium, which the
site's image doesn't have, so its composites (the atomizers with the product's bottle) are made
on the VPS by hand (`deploy/vps/decants.sh`). Until then a new perfume's decants showed the
generic picture: three atomizers and no perfume. This module draws that composite here: the same
layout (`layout` repeats `decant_images.scene`'s arithmetic, which a test checks), the same
atomizer, ticks, labels, shadow and backdrop, the bottle multiplied onto the backdrop as
`mix-blend-mode: multiply` does. A later VPS render may still replace it; nothing here touches a
composite made there or a photo set by hand (`services/decant_images.py` decides that).
"""

import hashlib
import io
import logging
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.db import SessionLocal
from app.models import CategoryKind, Product, ProductVariant
from app.services import creatives, decant_images, storage

log = logging.getLogger(__name__)

FONTS = Path(__file__).resolve().parent.parent / "assets" / "fonts"
SERIF = FONTS / "CormorantGaramond_500Medium_Italic.ttf"
SANS = FONTS / "Manrope_700Bold.ttf"

# The numbers of scripts/decant_images.py (its TEMPLATE_VERSION 2).
CANVAS = 1800
UPSCALE_MAX = 2.4
MIN_BOTTLE_H = 800
BOTTLE_MAX_H = 1080
BOTTLE_MAX_W = 810
HERO_RATIO = 1.6
ASPECT = 0.245
BAND_AT = 0.37
BAND_H = 0.052

CHERRY = (0x5C, 0x10, 0x20)
DEEP = (0x2A, 0x07, 0x0E)
MUTED = (0x6B, 0x4A, 0x50)
BOX_GREY = (0xB9, 0xAE, 0xAB)
WHITE = (255, 255, 255)

# Drawn this many times larger, then made smaller: smooth edges without an SVG renderer.
SS = 3

ALU = [
    (0, "#8f989e"),
    (0.06, "#b9c0c5"),
    (0.16, "#e3e7ea"),
    (0.3, "#fdfdfd"),
    (0.46, "#eef0f2"),
    (0.72, "#cfd5d9"),
    (0.9, "#a2abb1"),
    (1, "#7d868c"),
]
GOLD = [
    (0, "#5e3f0a"),
    (0.14, "#b8892b"),
    (0.36, "#fff4bd"),
    (0.5, "#e9c05a"),
    (0.8, "#9c6f1a"),
    (1, "#4f350a"),
]
# (offset, colour, opacity)
GOLD_SIDE = [
    (0, "#000000", 0.5),
    (0.14, "#000000", 0),
    (0.3, "#ffffff", 0.5),
    (0.42, "#ffffff", 0),
    (0.86, "#000000", 0),
    (1, "#000000", 0.55),
]
TOP_SHADE = [
    (0, "#ffffff", 0.9),
    (0.12, "#ffffff", 0),
    (0.86, "#8b949a", 0),
    (1, "#8b949a", 0.35),
]
BG_INNER = (0xF6, 0xF3, 0xEF)
BG_OUTER = (0xE8, 0xE3, 0xDD)


class LayoutError(ValueError):
    """The bottle can't stand on the vials' baseline: the generic picture stays."""


@dataclass
class Layout:
    """Where everything goes on the canvas (the same numbers as decant_images.scene)."""

    heights: list[float]
    widths: list[float]
    centres: list[float]
    base_y: float
    box: float
    label_gap: float
    label_y: float
    font_size: int
    bottle: Image.Image | None = None
    bottle_x: float = 0
    bottle_y: float = 0


def _hex(colour: str) -> tuple[int, int, int]:
    colour = colour.lstrip("#")
    return tuple(int(colour[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def _heights(sizes: list[int], hmax: float) -> list[float]:
    vmax = max(sizes)
    return [hmax * (v / vmax) ** 0.38 for v in sizes]


def bottle_cut(source: Image.Image) -> Image.Image:
    """The product photo trimmed to the bottle, its bottom at the bottle's real base
    (decant_images._bottle_cut)."""
    im = source.convert("RGB")
    g = im.convert("L")
    mask = g.point(lambda v: 255 if v < 244 else 0)
    box = mask.getbbox()
    if not box:
        return im
    left, top, right, bottom = box
    solid = g.point(lambda v: 255 if v < 226 else 0)
    px = solid.load()
    need = max(3, int((right - left) * 0.02))
    for y in range(bottom - 1, top, -1):
        if sum(1 for x in range(left, right) if px[x, y]) >= need:
            bottom = y + 1
            break
    return im.crop((left, top, right, bottom))


def _bottom_row(im: Image.Image) -> int:
    g = im.convert("L").point(lambda v: 255 if v < 226 else 0)
    px = g.load()
    need = max(3, int(im.width * 0.02))
    for y in range(im.height - 1, -1, -1):
        if sum(1 for x in range(im.width) if px[x, y]) >= need:
            return y + 1
    return im.height


def layout(sizes: list[int], bottle: Image.Image | None = None) -> Layout:
    cut = bh = bw = None
    hmax = 960.0
    vial_gap = 60 if bottle is not None else 160
    hero_gap = 2 * vial_gap
    if bottle is not None:
        cut = bottle_cut(bottle)
        bh = min(BOTTLE_MAX_H, max(MIN_BOTTLE_H, cut.height * UPSCALE_MAX))
        bw = bh * cut.width / cut.height
        if bw > BOTTLE_MAX_W:
            bw, bh = BOTTLE_MAX_W, BOTTLE_MAX_W * cut.height / cut.width
        for _ in range(6):
            hmax = bh / HERO_RATIO
            total = (
                sum(h * ASPECT for h in _heights(sizes, hmax))
                + vial_gap * (len(sizes) - 1)
                + hero_gap
                + bw
            )
            if total <= CANVAS * 0.8:
                break
            k = CANVAS * 0.8 / total
            bh, bw = bh * k, bw * k
        cut = cut.resize((round(bw), round(bh)), Image.LANCZOS).filter(
            ImageFilter.UnsharpMask(radius=1.6, percent=60, threshold=2)
        )
        hmax = bh / HERO_RATIO
    heights = _heights(sizes, hmax)
    widths = [h * ASPECT for h in heights]
    box = 96 if bottle is not None else 120
    label_gap, label_y = 40, 105
    tall = max(bh or 0, hmax + label_gap + box)
    base_y = CANVAS / 2 + (tall - (label_y + 50)) / 2

    xs, x = [], 0.0
    for w in widths:
        xs.append(x)
        x += w + vial_gap
    x += hero_gap - vial_gap
    bx = x
    extent = x + (bw or 0) if bottle is not None else x - vial_gap
    parts = [(xx + w / 2, w * h) for xx, w, h in zip(xs, widths, heights, strict=True)]
    if bottle is not None:
        parts.append((bx + bw / 2, 0.75 * bw * bh))
    mass_c = sum(c * a for c, a in parts) / sum(a for _, a in parts)
    shift = CANVAS / 2 - (extent / 2 + mass_c) / 2
    shift = min(max(shift, CANVAS * 0.1), CANVAS * 0.9 - extent)
    out = Layout(
        heights=heights,
        widths=widths,
        centres=[shift + xx + w / 2 for xx, w in zip(xs, widths, strict=True)],
        base_y=base_y,
        box=box,
        label_gap=label_gap,
        label_y=label_y,
        font_size=56 if bottle is None else 44,
    )
    if cut is not None:
        rows = _bottom_row(cut)
        img_y = base_y - rows
        if abs(img_y + rows - base_y) > 2:
            raise LayoutError("the bottle's base is off the baseline")
        out.bottle, out.bottle_x, out.bottle_y = cut, shift + bx, img_y
    return out


# --- drawing -------------------------------------------------------------------------------


def _stops_at(stops: list, t: float) -> tuple:
    """The gradient's colour (and opacity, if the stops have one) at t in 0..1."""
    for (o0, *a), (o1, *b) in zip(stops, stops[1:], strict=False):
        if t <= o1:
            k = 0 if o1 == o0 else (t - o0) / (o1 - o0)
            c0, c1 = _hex(a[0]), _hex(b[0])
            colour = tuple(round(c0[i] + (c1[i] - c0[i]) * k) for i in range(3))
            if len(a) > 1:
                return (*colour, round(255 * (a[1] + (b[1] - a[1]) * k)))
            return (*colour, 255)
    last = stops[-1]
    return (*_hex(last[1]), round(255 * last[2]) if len(last) > 2 else 255)


def _gradient(w: int, h: int, stops: list, vertical: bool = False) -> Image.Image:
    n = h if vertical else w
    line = Image.new("RGBA", (1, n) if vertical else (n, 1))
    line.putdata([_stops_at(stops, (i + 0.5) / n) for i in range(n)])
    return line.resize((w, h), Image.NEAREST)


def _shape(size: tuple[int, int], box: tuple[float, float, float, float], r: float) -> Image.Image:
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=r, fill=255)
    return mask


def _fill(tile: Image.Image, mask: Image.Image, paint: Image.Image, opacity: float = 1.0) -> None:
    """Paint (an RGBA picture of the tile's size) through mask, at opacity."""
    alpha = ImageChops.multiply(paint.getchannel("A"), mask)
    if opacity < 1:
        alpha = alpha.point(lambda v: round(v * opacity))
    layer = paint.copy()
    layer.putalpha(alpha)
    tile.alpha_composite(layer)


def _solid(size: tuple[int, int], colour: tuple[int, int, int]) -> Image.Image:
    return Image.new("RGBA", size, (*colour, 255))


def vial_tile(height: float) -> tuple[Image.Image, float]:
    """One atomizer of this height on a transparent tile, drawn SS times larger and made small.
    Returns the tile and the x of the vial's left edge inside it (the band is a hair wider)."""
    h = height * SS
    w = h * ASPECT
    pad = w * 0.02 + SS
    tw, th = int(w + 2 * pad) + 1, int(h + pad) + 1
    size = (tw, th)
    tile = Image.new("RGBA", size, (0, 0, 0, 0))
    x0, top, base = pad, 0.0, h
    r_top, r_bot = w * 0.06, w * 0.10
    # The cap's corners are smaller than the bottom's: the top half of one shape, the bottom
    # half of the other.
    lower = _shape(size, (x0, top, x0 + w, base), r_bot)
    upper = _shape(size, (x0, top, x0 + w, base), r_top)
    top_half = Image.new("L", size, 0)
    ImageDraw.Draw(top_half).rectangle((0, 0, tw, int(h / 2)), fill=255)
    body = Image.composite(upper, lower, top_half)

    alu = Image.new("RGBA", size, (0, 0, 0, 0))
    alu.paste(_gradient(int(w) + 1, th, ALU), (int(x0), 0))
    _fill(tile, body, alu)
    shade = Image.new("RGBA", size, (0, 0, 0, 0))
    shade.paste(_gradient(tw, int(h) + 1, TOP_SHADE, vertical=True), (0, int(top)))
    _fill(tile, body, shade)
    # The fine edge line of the cap and the bottom.
    edge = Image.new("L", size, 0)
    ImageDraw.Draw(edge).rounded_rectangle(
        (x0, top, x0 + w, base), radius=r_bot, outline=255, width=max(1, round(w * 0.006))
    )
    _fill(tile, edge, _solid(size, _hex("#b4bcc1")))

    band_y = top + h * BAND_AT
    band_h = h * BAND_H
    # Matte soft highlights.
    for y, hh, op in ((top + h * 0.03, h * 0.32, 0.9), (band_y + band_h + h * 0.05, h * 0.5, 0.85)):
        _fill(
            tile,
            _shape(size, (x0 + w * 0.2, y, x0 + w * 0.3, y + hh), w * 0.05),
            _solid(size, WHITE),
            op,
        )
    # The seam of the cap above the band.
    seam_y = band_y - h * 0.03
    s1, s2 = max(1.5 * SS, w * 0.008), max(1.2 * SS, w * 0.006)
    _fill(
        tile, _shape(size, (x0, seam_y, x0 + w, seam_y + s1), 0), _solid(size, _hex("#8a9298")), 0.8
    )
    _fill(
        tile, _shape(size, (x0, seam_y + s1, x0 + w, seam_y + s1 + s2), 0), _solid(size, WHITE), 0.8
    )
    # The polished gold band, a hair wider than the body.
    bx0, bw = x0 - w * 0.012, w * 1.024
    band = _shape(size, (bx0, band_y, bx0 + bw, band_y + band_h), 0)
    gold = Image.new("RGBA", size, (0, 0, 0, 0))
    gold.paste(
        _gradient(int(bw) + 2, int(band_h) + 2, GOLD, vertical=True), (int(bx0), int(band_y))
    )
    _fill(tile, band, gold)
    side = Image.new("RGBA", size, (0, 0, 0, 0))
    side.paste(_gradient(int(bw) + 2, th, GOLD_SIDE), (int(bx0), 0))
    _fill(tile, band, side)
    _fill(
        tile,
        _shape(
            size,
            (x0 + w * 0.1, band_y + band_h * 0.14, x0 + w * 0.9, band_y + band_h * 0.24),
            band_h * 0.05,
        ),
        _solid(size, WHITE),
        0.9,
    )
    line = max(1.5 * SS, band_h * 0.06)
    _fill(
        tile,
        _shape(size, (bx0, band_y + band_h - line, bx0 + bw, band_y + band_h), 0),
        _solid(size, _hex("#3d2a07")),
        0.55,
    )
    # The shop's name, printed along the body.
    below = base - band_y - band_h
    font_size = min(below * 0.6 / 1.8, w * 0.62)
    font = _font(SERIF, max(1, round(font_size)))
    word = Image.new("L", (int(below), int(font_size * 2)), 0)
    ImageDraw.Draw(word).text(
        (word.width / 2, word.height / 2), "Kyko", font=font, fill=255, anchor="mm"
    )
    word = word.rotate(90, expand=True)
    cx, cy = x0 + w / 2 + w * 0.1, band_y + band_h + below * 0.5
    text_mask = Image.new("L", size, 0)
    text_mask.paste(word, (round(cx - word.width / 2), round(cy - word.height / 2)))
    _fill(tile, text_mask, _solid(size, CHERRY))

    small = tile.resize((max(1, round(tw / SS)), max(1, round(th / SS))), Image.LANCZOS)
    return small, pad / SS


@cache
def _font(path: Path, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(path), size)


def _backdrop() -> Image.Image:
    """The radial backdrop of the SVG (cx .5, cy .55, r .7)."""
    r = round(CANVAS * 0.7)
    grad = Image.radial_gradient("L").resize((2 * r, 2 * r), Image.BILINEAR)
    cx, cy = CANVAS * 0.5, CANVAS * 0.55
    mask = grad.crop((round(r - cx), round(r - cy), round(r - cx) + CANVAS, round(r - cy) + CANVAS))
    return Image.composite(
        Image.new("RGB", (CANVAS, CANVAS), BG_OUTER),
        Image.new("RGB", (CANVAS, CANVAS), BG_INNER),
        mask,
    )


def _shadow(canvas: Image.Image, cx: float, base_y: float, w: float) -> None:
    """The contact shadow: a soft ellipse on the baseline, the same under every object."""
    rx, ry = w * 0.62, 15
    size = (max(2, round(2 * rx * SS)), max(2, round(2 * ry * SS)))
    soft = Image.radial_gradient("L").resize(size, Image.BILINEAR)
    alpha = soft.point(lambda v: round(max(0.0, 1 - v / 128) * 0.55 * 255) if v < 128 else 0)
    layer = Image.new("RGBA", size, (*DEEP, 0))
    layer.putalpha(alpha)
    layer = layer.resize((round(2 * rx), round(2 * ry)), Image.LANCZOS)
    canvas.alpha_composite(layer, (round(cx - rx), round(base_y + 3 - ry)))
    rx2, ry2 = w * 0.42, 5
    core = Image.new("RGBA", (round(2 * rx2 * SS), round(2 * ry2 * SS)), (*DEEP, 0))
    ImageDraw.Draw(core).ellipse(
        (0, 0, core.width - 1, core.height - 1), fill=(*DEEP, round(0.22 * 255))
    )
    core = core.resize((round(2 * rx2), round(2 * ry2)), Image.LANCZOS)
    canvas.alpha_composite(core, (round(cx - rx2), round(base_y + 1 - ry2)))


def _checkbox(canvas: Image.Image, cx: float, bottom: float, checked: bool, box: float) -> None:
    s = box * SS
    sw = s * 0.075
    pad = round(sw)
    tile = Image.new("RGBA", (round(s) + 2 * pad, round(s) + 2 * pad), (0, 0, 0, 0))
    d = ImageDraw.Draw(tile)
    stroke = CHERRY if checked else BOX_GREY
    d.rounded_rectangle(
        (pad, pad, pad + s, pad + s), radius=s * 0.1, fill=WHITE, outline=stroke, width=round(sw)
    )
    if checked:
        pts = [(pad + s * a, pad + s * b) for a, b in ((0.2, 0.52), (0.43, 0.74), (0.86, 0.2))]
        lw = round(sw * 1.4)
        d.line(pts, fill=CHERRY, width=lw, joint="curve")
        for x, y in (pts[0], pts[-1]):
            d.ellipse((x - lw / 2, y - lw / 2, x + lw / 2, y + lw / 2), fill=CHERRY)
    tile = tile.resize((round(tile.width / SS), round(tile.height / SS)), Image.LANCZOS)
    p = pad / SS
    canvas.alpha_composite(tile, (round(cx - box / 2 - p), round(bottom - box - p)))


def render(sizes: list[int], chosen: int, bottle: Image.Image | None = None) -> Image.Image:
    """The picture of `chosen` ml: the vials of all `sizes`, that one ticked, the bottle (if any)
    on the right. Raises LayoutError when the bottle can't be placed."""
    sizes = sorted(set(sizes))
    lay = layout(sizes, bottle)
    canvas = _backdrop().convert("RGBA")
    draw = ImageDraw.Draw(canvas)
    font = _font(SANS, lay.font_size)
    for v, h, w, cx in zip(sizes, lay.heights, lay.widths, lay.centres, strict=True):
        _shadow(canvas, cx, lay.base_y, w)
        tile, inset = vial_tile(h)
        canvas.alpha_composite(tile, (round(cx - w / 2 - inset), round(lay.base_y - h)))
        _checkbox(canvas, cx, lay.base_y - h - lay.label_gap, v == chosen, lay.box)
        draw.text(
            (cx, lay.base_y + lay.label_y),
            f"{v} мл",
            font=font,
            fill=CHERRY if v == chosen else MUTED,
            anchor="ms",
        )
    if lay.bottle is not None:
        _shadow(canvas, lay.bottle_x + lay.bottle.width / 2, lay.base_y, lay.bottle.width)
        x, y = round(lay.bottle_x), round(lay.bottle_y)
        flat = canvas.convert("RGB")
        region = flat.crop((x, y, x + lay.bottle.width, y + lay.bottle.height))
        flat.paste(ImageChops.multiply(region, lay.bottle), (x, y))
        return flat
    return canvas.convert("RGB")


# --- a product's own pictures ----------------------------------------------------------------

# scripts/decant_batch.check's limits: only a lone bottle on white is drawn beside the atomizers.
MIN_SIDE = 400  # a smaller photo is too soft even at 1.5x
EDGE_WHITE = 245  # the photo's edges must be at least this light
OBJECT = 250  # darker than this is "object" (pale glass included)
MIN_PART = 0.08  # a second object this big (share of the main one) means a set or a box
# The version of this drawing: a change to it gives every picture a new name.
VERSION = "pil-1"


def bottle_problem(im: Image.Image) -> str | None:
    """None when the photo is a lone bottle on white, else why it isn't drawn
    (scripts/decant_batch.check)."""
    if min(im.size) < MIN_SIDE:
        return "small"
    g = im.convert("L")
    w, h = g.size
    edge = [g.getpixel((x, y)) for x in range(0, w, 7) for y in (0, h - 1)]
    edge += [g.getpixel((x, y)) for y in range(0, h, 7) for x in (0, w - 1)]
    if min(edge) < EDGE_WHITE or sum(edge) / len(edge) < 250:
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


def replaceable(url: str | None) -> bool:
    """A decant photo this module may draw over: none, the generic picture or a composite (made
    here or on the VPS). A photo the owner set by hand is never touched."""
    return not url or "/decants/" in url


def refresh(db: Session, product_id: int) -> int:
    """Draw the product's decants with its own bottle and point them at the pictures. Only decants
    whose photo is `replaceable` change. A product whose photo was taken away, or is not a lone
    bottle on white, gets the generic pictures back (no picture of its old bottle stays); a photo
    that can't be read just now keeps what it has. Returns how many decants changed; the caller
    commits."""
    product = db.get(Product, product_id, options=[selectinload(Product.variants)])
    if product is None or product.kind != CategoryKind.perfume:
        return 0
    decants = [v for v in product.variants if v.is_decant and not v.option and v.volume_ml]
    targets = [v for v in decants if replaceable(v.photo_url)]
    if not targets:
        return 0
    image_url = product.image_url
    photo = creatives.load_photo(image_url)
    if image_url and photo is None:
        return 0  # unreadable for now (the bucket, the network): keep what it has
    if photo is None or bottle_problem(photo):
        # Only a picture of a bottle goes back to the generic one; none or the generic stays.
        generic = {
            v.volume_ml: decant_images.url_for(v.volume_ml)
            for v in targets
            if v.photo_url and v.photo_url != decant_images.url_for(v.volume_ml)
        }
        return _write(db, product_id, image_url, targets, generic) if generic else 0
    sizes = sorted({v.volume_ml for v in decants})
    digest = hashlib.sha256(
        photo.tobytes() + VERSION.encode() + ",".join(map(str, sizes)).encode()
    ).hexdigest()[:10]

    def key(ml: int) -> str:
        return f"decants/{product_id}{decant_images.DRAWN}{digest}-{ml}.webp"

    urls: dict[int, str] = {}
    for ml in sorted(
        {v.volume_ml for v in targets if not (v.photo_url or "").endswith(key(v.volume_ml))}
    ):
        out = io.BytesIO()
        render(sizes, ml, photo).save(out, "WEBP", quality=82, method=6)
        urls[ml] = storage.save(key(ml), out.getvalue(), "image/webp")
    if not urls:
        return 0
    return _write(db, product_id, image_url, targets, urls)


def _write(
    db: Session, product_id: int, image_url: str | None, targets: list, urls: dict[int, str]
) -> int:
    """Point the decants at `urls` (by volume). Drawing takes seconds: the owner may have set a
    decant's photo by hand, or the product's photo, meanwhile, so both are read again under a lock
    and neither is written over. The volumes are locked before the product, in id order, as the
    importer locks every volume before it writes products; FOR NO KEY UPDATE
    (`key_share`) is the lock an UPDATE takes, so the foreign-key checks of rows inserted for this
    product or its volumes (an order's stock movements, a new volume) never wait on it."""
    locked = db.scalars(
        select(ProductVariant)
        .where(ProductVariant.id.in_([v.id for v in targets]))
        .order_by(ProductVariant.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    ).all()
    current = db.scalar(
        select(Product.image_url).where(Product.id == product_id).with_for_update(key_share=True)
    )
    if current != image_url:
        return 0  # the new photo's own refresh draws it
    changed = 0
    for v in locked:
        if v.volume_ml in urls and replaceable(v.photo_url) and v.photo_url != urls[v.volume_ml]:
            v.photo_url = urls[v.volume_ml]
            changed += 1
    return changed


def refresh_in_background(product_id: int) -> None:
    """`refresh` after the response, in its own session: a failure leaves the old pictures."""
    try:
        with SessionLocal() as db:
            if refresh(db, product_id):
                db.commit()
    except Exception:  # noqa: BLE001 - a picture must never break saving a product
        log.warning("Decant pictures of product %s were not drawn", product_id, exc_info=True)
