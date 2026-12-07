# ruff: noqa: E501
"""Pictures for the decant («распив») sizes: spray vials with a tick on the chosen size.

    python scripts/decant_images.py --sizes 3,5,10 --out ../frontend/public/decants
    python scripts/decant_images.py --sizes 5,10,15 --out /tmp/d --bottle ../frontend/public/bottles/x.jpg

Original artwork drawn as SVG and rendered by Chromium (Playwright, `node scripts/decants/
render_svg.mjs`), then written as PNG + WebP. Colours and fonts are the shop's own
(frontend/src/app/globals.css, app/assets/fonts). One picture per size: that size's vial is ticked.
With --bottle the product's real photo stands on the right (per-product composite).
Output is deterministic: the same arguments give the same bytes.
"""

import argparse
import base64
import io
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageFilter

HERE = Path(__file__).resolve().parent
FONTS = HERE.parent / "app" / "assets" / "fonts"

# The shop's palette (frontend/src/app/globals.css, mobile theme).
CHERRY = "#5c1020"  # --color-cherry
CHERRY_LIGHT = "#7a2136"  # --color-cherry-light
DEEP = "#2a070e"  # --color-deep / ink
PEARL = "#f4ede4"  # --color-pearl
NACRE = "#e9c9be"  # --color-nacre
CREAM = "#faf6f1"  # --color-cream
MUTED = "#6b4a50"  # --color-muted
BOX_GREY = "#b9aeab"

CANVAS = 1800
UPSCALE_MAX = 2.4  # a bottle photo is enlarged at most this much
MIN_BOTTLE_H = 800  # ...but a bottle is never smaller than this on the picture
BOTTLE_MAX_H = 1080  # ~60% of the picture
BOTTLE_MAX_W = 810  # ~45%
HERO_RATIO = 1.6  # the bottle is this many times as tall as the 10 ml atomizer
TEMPLATE_VERSION = 2
SERIF = "CormorantGaramond_500Medium_Italic.ttf"
SANS = "Manrope_700Bold.ttf"

# The atomizer we sell: a slim matte white aluminium cylinder, a flat cap, a polished gold band.
ASPECT = 0.245  # width / height
BAND_AT = 0.37  # the band's top, from the top of the vial (share of the height)
BAND_H = 0.052


def _defs() -> str:
    return f"""
<defs>
  <linearGradient id="alu" x1="0" x2="1">
    <stop offset="0" stop-color="#8f989e"/><stop offset=".06" stop-color="#b9c0c5"/>
    <stop offset=".16" stop-color="#e3e7ea"/><stop offset=".3" stop-color="#fdfdfd"/>
    <stop offset=".46" stop-color="#eef0f2"/><stop offset=".72" stop-color="#cfd5d9"/>
    <stop offset=".9" stop-color="#a2abb1"/><stop offset="1" stop-color="#7d868c"/>
  </linearGradient>
  <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#5e3f0a"/><stop offset=".14" stop-color="#b8892b"/>
    <stop offset=".36" stop-color="#fff4bd"/><stop offset=".5" stop-color="#e9c05a"/>
    <stop offset=".8" stop-color="#9c6f1a"/><stop offset="1" stop-color="#4f350a"/>
  </linearGradient>
  <linearGradient id="goldside" x1="0" x2="1">
    <stop offset="0" stop-color="#000" stop-opacity=".5"/><stop offset=".14" stop-color="#000" stop-opacity="0"/>
    <stop offset=".3" stop-color="#fff" stop-opacity=".5"/><stop offset=".42" stop-color="#fff" stop-opacity="0"/>
    <stop offset=".86" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".55"/>
  </linearGradient>
  <linearGradient id="topshade" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset=".12" stop-color="#fff" stop-opacity="0"/>
    <stop offset=".86" stop-color="#8b949a" stop-opacity="0"/><stop offset="1" stop-color="#8b949a" stop-opacity=".35"/>
  </linearGradient>
  <radialGradient id="shadow"><stop offset="0" stop-color="{DEEP}" stop-opacity=".55"/>
    <stop offset="1" stop-color="{DEEP}" stop-opacity="0"/></radialGradient>
  <linearGradient id="refl" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="bg" cx=".5" cy=".55" r=".7">
    <stop offset="0" stop-color="#f6f3ef"/><stop offset="1" stop-color="#e8e3dd"/>
  </radialGradient>
</defs>"""


def _font_css() -> str:
    def face(name: str, file: str, style: str, weight: int) -> str:
        data = base64.b64encode((FONTS / file).read_bytes()).decode()
        return (
            f"@font-face{{font-family:'{name}';font-style:{style};font-weight:{weight};"
            f"src:url(data:font/ttf;base64,{data}) format('truetype')}}"
        )

    return (
        "<style>"
        + face("KykoSerif", SERIF, "italic", 500)
        + face("KykoSans", SANS, "normal", 700)
        + "</style>"
    )


def vial(cx: float, base_y: float, height: float) -> tuple[str, float]:
    """One atomizer standing on base_y, centred on cx; returns (svg, top y)."""
    w = height * ASPECT
    x0 = cx - w / 2
    top = base_y - height
    r_top, r_bot = w * 0.06, w * 0.10
    band_y = top + height * BAND_AT
    band_h = height * BAND_H
    body = (
        f"M{x0 + r_top} {top} H{x0 + w - r_top} Q{x0 + w} {top} {x0 + w} {top + r_top} "
        f"V{base_y - r_bot} Q{x0 + w} {base_y} {x0 + w - r_bot} {base_y} H{x0 + r_bot} "
        f"Q{x0} {base_y} {x0} {base_y - r_bot} V{top + r_top} Q{x0} {top} {x0 + r_top} {top} Z"
    )
    below = base_y - band_y - band_h
    label_x = cx + w * 0.1
    label_y = band_y + band_h + below * 0.5
    label_len = below * 0.6  # the word spans ~60% of the body under the band
    label_size = label_len / 1.8
    parts = [
        f'<path d="{body}" fill="url(#alu)"/>',
        f'<path d="{body}" fill="url(#topshade)"/>',
        # fine edge line of the cap and the bottom
        f'<path d="{body}" fill="none" stroke="#b4bcc1" stroke-width="{w * 0.006}"/>',
        # matte soft highlight
        f'<rect x="{x0 + w * 0.2}" y="{top + height * 0.03}" width="{w * 0.1}" height="{height * 0.32}" rx="{w * 0.05}" fill="#fff" opacity=".9"/>',
        f'<rect x="{x0 + w * 0.2}" y="{band_y + band_h + height * 0.05}" width="{w * 0.1}" height="{height * 0.5}" rx="{w * 0.05}" fill="#fff" opacity=".85"/>',
        # the seam of the cap above the band
        f'<rect x="{x0}" y="{band_y - height * 0.03}" width="{w}" height="{max(1.5, w * 0.008)}" fill="#8a9298" opacity=".8"/>',
        f'<rect x="{x0}" y="{band_y - height * 0.03 + max(1.5, w * 0.008)}" width="{w}" height="{max(1.2, w * 0.006)}" fill="#fff" opacity=".8"/>',
        # polished gold band, a hair wider than the body
        f'<rect x="{x0 - w * 0.012}" y="{band_y}" width="{w * 1.024}" height="{band_h}" fill="url(#gold)"/>',
        f'<rect x="{x0 - w * 0.012}" y="{band_y}" width="{w * 1.024}" height="{band_h}" fill="url(#goldside)"/>',
        f'<rect x="{x0 + w * 0.1}" y="{band_y + band_h * 0.14}" width="{w * 0.8}" height="{band_h * 0.1}" rx="{band_h * 0.05}" fill="#fff" opacity=".9"/>',
        f'<rect x="{x0 - w * 0.012}" y="{band_y + band_h - max(1.5, band_h * 0.06)}" width="{w * 1.024}" height="{max(1.5, band_h * 0.06)}" fill="#3d2a07" opacity=".55"/>',
        # the shop's name, printed along the body
        f'<text transform="translate({label_x} {label_y}) rotate(-90)" text-anchor="middle" '
        f'dominant-baseline="central" font-family="KykoSerif" font-style="italic" font-weight="500" '
        f'font-size="{min(label_size, w * 0.62)}" fill="{CHERRY}">Kyko</text>',
    ]
    return "\n".join(parts), top


def shadow(cx: float, base_y: float, w: float) -> str:
    """The one contact shadow of the picture: a soft ellipse on the baseline, same for every object."""
    return (
        f'<ellipse cx="{cx}" cy="{base_y + 3}" rx="{w * 0.62}" ry="15" fill="url(#shadow)"/>'
        f'<ellipse cx="{cx}" cy="{base_y + 1}" rx="{w * 0.42}" ry="5" fill="{DEEP}" opacity=".22"/>'
    )


def checkbox(cx: float, bottom: float, checked: bool, size: float) -> str:
    x, y = cx - size / 2, bottom - size
    sw = size * 0.075
    stroke = CHERRY if checked else BOX_GREY
    out = f'<rect x="{x}" y="{y}" width="{size}" height="{size}" rx="{size * 0.1}" fill="#fff" stroke="{stroke}" stroke-width="{sw}"/>'
    if checked:
        out += (
            f'<path d="M{x + size * 0.2} {y + size * 0.52} L{x + size * 0.43} {y + size * 0.74} '
            f'L{x + size * 0.86} {y + size * 0.2}" fill="none" stroke="{CHERRY}" stroke-width="{sw * 1.4}" '
            f'stroke-linecap="round" stroke-linejoin="round"/>'
        )
    return out


def _heights(sizes: list[int], hmax: float) -> list[float]:
    vmax = max(sizes)
    return [hmax * (v / vmax) ** 0.38 for v in sizes]


def _bottle_cut(source: "Path | Image.Image") -> Image.Image:
    """The product photo trimmed to the bottle. Photos are 600×600 on pure white (normalize_photos),
    so the white is kept and multiplied away by `mix-blend-mode`; only the box is cut.

    The bottom is the bottle's real base: the lowest row that has solid content (not the faint
    reflection or shadow a studio photo leaves under the glass), so it can stand exactly on the
    baseline."""
    im = (source if isinstance(source, Image.Image) else Image.open(source)).convert("RGB")
    g = im.convert("L")
    w, h = g.size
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
    """Index just past the last row of solid content (same rule as _bottle_cut)."""
    g = im.convert("L").point(lambda v: 255 if v < 226 else 0)
    px = g.load()
    need = max(3, int(im.width * 0.02))
    for y in range(im.height - 1, -1, -1):
        if sum(1 for x in range(im.width) if px[x, y]) >= need:
            return y + 1
    return im.height


BASELINE_TOLERANCE = 2  # px: the bottle's base and the vials' bases must be on one line


class LayoutError(ValueError):
    """The picture can't be laid out properly: the product goes to the review list."""


def scene(sizes: list[int], chosen: int, bottle: "Path | Image.Image | None" = None) -> str:
    """Without a bottle: the vials alone, centred. With one: the vials as a set, the full-size bottle
    to the right as the hero, one ground line under all of them, one kind of shadow, about 10% of
    margin around, the group centred by its visual mass."""
    cut = bh = bw = None
    hmax = 960.0
    vial_gap = 60 if bottle is not None else 160
    hero_gap = 2 * vial_gap  # the bottle stands apart from the set: twice the gap between vials
    if bottle is not None:
        cut = _bottle_cut(bottle)
        bh = min(BOTTLE_MAX_H, max(MIN_BOTTLE_H, cut.height * UPSCALE_MAX))
        bw = bh * cut.width / cut.height
        if bw > BOTTLE_MAX_W:
            bw, bh = BOTTLE_MAX_W, BOTTLE_MAX_W * cut.height / cut.width
        for _ in range(6):  # shrink until the group fits inside the 10% margins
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
    base_y = CANVAS / 2 + (tall - (label_y + 50)) / 2  # vertical centre of [top .. size labels]

    # x of each object, left to right, before centring
    xs, x = [], 0.0
    for w in widths:
        xs.append(x)
        x += w + vial_gap
    x += hero_gap - vial_gap
    bx = x
    extent = x + (bw or 0) if bottle is not None else x - vial_gap
    # centre by visual mass: the mean of the box centre and the centre of mass (areas)
    parts = [(xx + w / 2, w * h) for xx, w, h in zip(xs, widths, heights, strict=True)]
    if bottle is not None:
        parts.append((bx + bw / 2, 0.75 * bw * bh))
    mass_c = sum(c * a for c, a in parts) / sum(a for _, a in parts)
    shift = CANVAS / 2 - (extent / 2 + mass_c) / 2
    shift = min(max(shift, CANVAS * 0.1), CANVAS * 0.9 - extent)
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{CANVAS}" height="{CANVAS}" viewBox="0 0 {CANVAS} {CANVAS}">',
        _font_css(),
        _defs(),
        f'<rect width="{CANVAS}" height="{CANVAS}" fill="url(#bg)"/>',
    ]
    vial_base = base_y
    for v, h, w, xx in zip(sizes, heights, widths, xs, strict=True):
        cx = shift + xx + w / 2
        svg.append(shadow(cx, vial_base, w))
        body, top = vial(cx, vial_base, h)
        svg.append(body)
        svg.append(checkbox(cx, top - label_gap, v == chosen, box))
        colour = CHERRY if v == chosen else MUTED
        svg.append(
            f'<text x="{cx}" y="{vial_base + label_y}" text-anchor="middle" font-family="KykoSans" font-weight="700" '
            f'font-size="{56 if bottle is None else 44}" fill="{colour}">{v} мл</text>'
        )
    if bottle is not None:
        # the picture's last solid row lands on the vials' baseline
        rows = _bottom_row(cut)
        img_y = vial_base - rows
        bottle_base = img_y + rows
        if abs(bottle_base - vial_base) > BASELINE_TOLERANCE:
            raise LayoutError(f"baseline off by {bottle_base - vial_base:.1f}px")
        buf = io.BytesIO()
        cut.save(buf, "PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()
        svg.append(shadow(shift + bx + bw / 2, vial_base, bw))
        svg.append(
            f'<image x="{shift + bx}" y="{img_y}" width="{cut.width}" height="{cut.height}" '
            f'style="mix-blend-mode:multiply" xlink:href="data:image/png;base64,{b64}"/>'
        )
    svg.append("</svg>")
    return "\n".join(svg)


def template_hash() -> str:
    """Changes whenever the artwork or the renderer changes: cached composites are then redone."""
    import hashlib

    h = hashlib.sha256(f"v{TEMPLATE_VERSION}".encode())
    h.update(Path(__file__).read_bytes())
    h.update((HERE / "decants" / "render_svg.mjs").read_bytes())
    return h.hexdigest()[:12]


def render(items: dict[str, str], out: Path, png: bool = True) -> None:
    """items: file stem -> svg text. Writes <stem>.png and <stem>.webp into out."""
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        for stem, svg in items.items():
            (tmp_path / f"{stem}.svg").write_text(svg, encoding="utf-8")
        png_dir = tmp_path / "png"
        png_dir.mkdir()
        subprocess.run(
            [
                "node",
                str(HERE / "decants" / "render_svg.mjs"),
                str(tmp_path),
                str(png_dir),
                str(CANVAS),
            ],
            check=True,
        )
        for stem in items:
            im = Image.open(png_dir / f"{stem}.png").convert("RGB")
            if png:
                im.save(out / f"{stem}.png", optimize=True)
            im.save(out / f"{stem}.webp", quality=90, method=6)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--sizes", default="3,5,10", help="decant sizes in ml, e.g. 3,5,10 or 5,10,15")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--bottle", type=Path, help="a product photo to stand on the right")
    p.add_argument("--name", help="file stem prefix for composites (default: the photo's name)")
    args = p.parse_args(argv)
    sizes = sorted({int(x) for x in args.sizes.split(",") if x.strip()})
    if not sizes or sizes[0] <= 0:
        print("sizes must be positive numbers", file=sys.stderr)
        return 1
    stem = f"{args.name or args.bottle.stem}-" if args.bottle else ""
    items = {f"{stem}{v}": scene(sizes, v, args.bottle) for v in sizes}
    render(items, args.out)
    for stem_name in items:
        print(args.out / f"{stem_name}.webp")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
