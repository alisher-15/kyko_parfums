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

from PIL import Image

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
SERIF = "CormorantGaramond_500Medium_Italic.ttf"
SANS = "Manrope_700Bold.ttf"

# Vial anatomy in drawing units (1 unit = `s` pixels): cap + collar + neck + glass body.
CAP_H, COLLAR_H, NECK_H, BODY_H, BODY_W = 58, 28, 20, 168, 100
TOTAL_H = CAP_H + COLLAR_H + NECK_H + BODY_H


def _defs() -> str:
    return f"""
<defs>
  <linearGradient id="cap" x1="0" x2="1">
    <stop offset="0" stop-color="{DEEP}"/><stop offset=".35" stop-color="{CHERRY_LIGHT}"/>
    <stop offset=".6" stop-color="{CHERRY}"/><stop offset="1" stop-color="{DEEP}"/>
  </linearGradient>
  <linearGradient id="pearl" x1="0" x2="1">
    <stop offset="0" stop-color="#d9bfb3"/><stop offset=".3" stop-color="#fffaf5"/>
    <stop offset=".6" stop-color="{PEARL}"/><stop offset="1" stop-color="#cfae9f"/>
  </linearGradient>
  <linearGradient id="glass" x1="0" x2="1">
    <stop offset="0" stop-color="#e4dcd7" stop-opacity=".95"/>
    <stop offset=".18" stop-color="#fff" stop-opacity=".55"/>
    <stop offset=".7" stop-color="#fff" stop-opacity=".25"/>
    <stop offset="1" stop-color="#d8cdc7" stop-opacity=".95"/>
  </linearGradient>
  <linearGradient id="juice" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="{NACRE}" stop-opacity=".35"/>
    <stop offset="1" stop-color="{NACRE}" stop-opacity=".8"/>
  </linearGradient>
  <radialGradient id="shadow"><stop offset="0" stop-color="{DEEP}" stop-opacity=".22"/>
    <stop offset="1" stop-color="{DEEP}" stop-opacity="0"/></radialGradient>
  <radialGradient id="bg" cx=".5" cy=".55" r=".7">
    <stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fcfaf8"/>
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
    """One spray vial standing on base_y, centred on cx; returns (svg, top y)."""
    s = height / TOTAL_H
    bw, bh = BODY_W * s, BODY_H * s
    top = base_y - height
    body_y = base_y - bh
    neck_y = body_y - NECK_H * s
    collar_y = neck_y - COLLAR_H * s
    cap_y = collar_y - CAP_H * s
    r = bw * 0.13
    sh = bw * 0.2  # shoulder inset
    parts = [
        f'<ellipse cx="{cx}" cy="{base_y + 8 * s}" rx="{bw * 0.62}" ry="{9 * s}" fill="url(#shadow)"/>',
        # glass body with soft shoulders
        f'<path d="M{cx - bw / 2 + sh} {body_y} H{cx + bw / 2 - sh} Q{cx + bw / 2} {body_y} {cx + bw / 2} {body_y + sh} '
        f"V{base_y - r} Q{cx + bw / 2} {base_y} {cx + bw / 2 - r} {base_y} H{cx - bw / 2 + r} "
        f'Q{cx - bw / 2} {base_y} {cx - bw / 2} {base_y - r} V{body_y + sh} Q{cx - bw / 2} {body_y} {cx - bw / 2 + sh} {body_y} Z" '
        f'fill="url(#glass)" stroke="#cbbfb8" stroke-width="{1.6 * s}"/>',
        # perfume
        f'<path d="M{cx - bw / 2 + 2 * s} {body_y + bh * 0.3} H{cx + bw / 2 - 2 * s} V{base_y - r} '
        f"Q{cx + bw / 2 - 2 * s} {base_y - 2 * s} {cx + bw / 2 - r} {base_y - 2 * s} H{cx - bw / 2 + r} "
        f'Q{cx - bw / 2 + 2 * s} {base_y - 2 * s} {cx - bw / 2 + 2 * s} {base_y - r} Z" fill="url(#juice)"/>',
        # dip tube
        f'<rect x="{cx - 1.8 * s}" y="{neck_y}" width="{3.6 * s}" height="{base_y - neck_y - 10 * s}" fill="#fff" opacity=".85"/>',
        # highlight
        f'<rect x="{cx - bw / 2 + 9 * s}" y="{body_y + sh}" width="{6 * s}" height="{bh - sh - 16 * s}" rx="{3 * s}" fill="#fff" opacity=".85"/>',
        # label: the shop's name along the glass
        f'<text transform="translate({cx + 10 * s} {body_y + bh * 0.52}) rotate(-90)" text-anchor="middle" '
        f'font-family="KykoSerif" font-style="italic" font-weight="500" font-size="{40 * s}" fill="{CHERRY}">Kyko</text>',
        f'<text transform="translate({cx + 28 * s} {body_y + bh * 0.52}) rotate(-90)" text-anchor="middle" '
        f'font-family="KykoSans" font-weight="700" font-size="{6.4 * s}" letter-spacing="{1.6 * s}" fill="{MUTED}">KYKO.KZ</text>',
        # neck
        f'<rect x="{cx - 24 * s}" y="{neck_y}" width="{48 * s}" height="{NECK_H * s + 1}" fill="url(#cap)"/>',
        # pearl collar (the logo's pearl)
        f'<rect x="{cx - 44 * s}" y="{collar_y}" width="{88 * s}" height="{COLLAR_H * s}" rx="{6 * s}" fill="url(#pearl)" stroke="#bfa294" stroke-width="{1 * s}"/>',
        # actuator
        f'<rect x="{cx - 28 * s}" y="{cap_y}" width="{56 * s}" height="{CAP_H * s + 1}" rx="{7 * s}" fill="url(#cap)"/>',
        f'<circle cx="{cx - 6 * s}" cy="{cap_y + 20 * s}" r="{7 * s}" fill="url(#pearl)"/>',
        f'<rect x="{cx + 12 * s}" y="{cap_y + 6 * s}" width="{4 * s}" height="{CAP_H * s - 12 * s}" rx="{2 * s}" fill="#fff" opacity=".28"/>',
    ]
    return "\n".join(parts), top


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


def _bottle_cut(path: Path) -> Image.Image:
    """The product photo trimmed to the bottle. Photos are 600×600 on pure white (normalize_photos),
    so the white is left in and multiplied away by `mix-blend-mode`; only the box is cut."""
    im = Image.open(path).convert("RGB")
    mask = Image.eval(im.convert("L"), lambda v: 255 if v < 244 else 0)
    box = mask.getbbox()
    return im.crop(box) if box else im


def scene(sizes: list[int], chosen: int, bottle: Path | None = None) -> str:
    compact = bottle is not None
    hmax = 560 if compact else 880
    base_y = 1400
    gap = 80 if compact else 160
    heights = _heights(sizes, hmax)
    widths = [h / TOTAL_H * BODY_W for h in heights]
    total = sum(widths) + gap * (len(sizes) - 1)
    centre = 640 if compact else CANVAS / 2
    x = centre - total / 2
    box = 96 if compact else 120
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{CANVAS}" height="{CANVAS}" viewBox="0 0 {CANVAS} {CANVAS}">',
        _font_css(),
        _defs(),
        f'<rect width="{CANVAS}" height="{CANVAS}" fill="url(#bg)"/>',
    ]
    for v, h, w in zip(sizes, heights, widths, strict=True):
        cx = x + w / 2
        body, top = vial(cx, base_y, h)
        svg.append(body)
        svg.append(checkbox(cx, top - 46, v == chosen, box))
        weight = "700" if v == chosen else "700"
        colour = CHERRY if v == chosen else MUTED
        svg.append(
            f'<text x="{cx}" y="{base_y + 120}" text-anchor="middle" font-family="KykoSans" font-weight="{weight}" '
            f'font-size="{56 if not compact else 46}" fill="{colour}">{v} мл</text>'
        )
        x += w + gap
    if bottle is not None:
        cut = _bottle_cut(bottle)
        buf = io.BytesIO()
        cut.save(buf, "PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()
        bh = 900.0
        bw = bh * cut.width / cut.height
        if bw > 620:
            bw, bh = 620.0, 620.0 * cut.height / cut.width
        bx = 1390 - bw / 2
        svg.append(
            f'<ellipse cx="{1390}" cy="{base_y + 8}" rx="{bw * 0.5}" ry="26" fill="url(#shadow)"/>'
        )
        svg.append(
            f'<image x="{bx}" y="{base_y - bh}" width="{bw}" height="{bh}" preserveAspectRatio="xMidYMid meet" '
            f'style="mix-blend-mode:multiply" xlink:href="data:image/png;base64,{b64}"/>'
        )
    svg.append("</svg>")
    return "\n".join(svg)


def render(items: dict[str, str], out: Path) -> None:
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
