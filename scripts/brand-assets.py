#!/usr/bin/env python3
"""Makes every PS3Upload logo from the mark below, in the style of PS4Upload's and PS5Upload's: the console
as a black shape with white gaps, and the name in Titan One (branding/fonts, SIL Open Font License).

    branding/icon.svg, icon-dark.svg, logo.svg, logo-dark.svg    the masters
    client/public/icon.svg, client/src-tauri/icons/*             the app
    ps3/setup/ICON0.PNG, files/PIC1.PNG                          the PS3's menu: the picture, and what is behind it
    logo.png, site/assets/{logo,favicon,apple-touch-icon}.png    the README, the website (then run site-shots.py)

Needs rsvg-convert (brew install librsvg) and fontTools, and client/node_modules for the app's icons:

    python3 scripts/brand-assets.py
"""
import math
import pathlib
import random
import shutil
import subprocess
import tempfile

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
BLACK, WHITE = "#141416", "#ffffff"


def mark(ink, paper):
    """The first, curved PS3, lying flat. Drawn in 34..226 x 58..184, like the marks of the other apps."""
    return f"""<ellipse cx="131" cy="180" rx="94" ry="3.5" fill="{ink}" opacity="0.9"/>
  <g fill="{ink}">
    <path d="M36 101 Q115 63 194 101 L224 77 Q145 39 66 77 Z"/>
    <path d="M34 109 Q115 69 196 109 L196 126 L34 126 Z"/>
    <path d="M201 107 L226 86 L226 104 L201 125 Z"/>
    <path d="M44 132 L188 132 L188 162 Q188 168 182 168 L50 168 Q44 168 44 162 Z"/>
    <path d="M193 137 L218 116 L218 141 Q218 145 215 147.5 L193 166 Z"/>
  </g>
  <rect x="112" y="142" width="64" height="3.4" rx="1.7" fill="{paper}"/>
  <rect x="56" y="152" width="9" height="5" rx="1.5" fill="{paper}"/>
  <rect x="69" y="152" width="9" height="5" rx="1.5" fill="{paper}"/>
  <circle cx="180" cy="117" r="2.4" fill="{paper}"/>
  <circle cx="171" cy="117" r="2.4" fill="{paper}"/>"""


def icon(ink, paper):
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect width="256" height="256" rx="58" fill="{paper}"/>
  <g transform="translate(0 8)">
  {mark(ink, paper)}
  </g>
</svg>
"""


def menu_bar():
    """The Mac's menu bar: black and see-through, macOS gives it its color."""
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="28 28 200 200" width="200" height="200">
  <mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">{mark("#fff", "#000")}</mask>
  <rect width="256" height="256" mask="url(#m)"/>
</svg>
"""


def name(height):
    """PS3UPLOAD as a path with capitals this high, from (0, 0); and its width."""
    font = TTFont(ROOT / "branding/fonts/TitanOne-Regular.ttf")
    glyphs, letters, widths = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
    k = height / font["OS/2"].sCapHeight
    pen, x = SVGPathPen(glyphs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip(".")), 0
    for c in "PS3UPLOAD":
        glyphs[letters[ord(c)]].draw(TransformPen(pen, (k, 0, 0, -k, x, height)))
        x += widths[letters[ord(c)]][0] * k
    return pen.getCommands(), x


def logo(ink, paper):
    path, width = name(52)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="24 44 {width + 256:.0f} 152" width="{width + 256:.0f}" height="152">
  {mark(ink, paper)}
  <path transform="translate(254 94)" fill="{ink}" d="{path}"/>
</svg>
"""


def silk(width, middle, height, lines, seed, strength):
    """The PS3 menu's wave: many thin lines that swing together, brighter where they meet."""
    rnd = random.Random(seed)
    a, b, c = (rnd.uniform(0, 2 * math.pi) for _ in range(3))
    out = []
    for i in range(lines):
        k = i / (lines - 1)
        points = []
        for n in range(49):
            x = width * n / 48
            u = 2 * math.pi * n / 48
            y = middle + height * (0.55 * math.sin(0.8 * u + a) + 0.25 * math.sin(1.7 * u + b + 1.4 * k) + (k - 0.5) * (0.25 + 0.75 * math.sin(0.5 * u + c) ** 2))
            points.append(f"{x:.1f} {y:.1f}")
        light = strength * (0.25 + 0.75 * math.sin(math.pi * k) ** 2)
        out.append(f'<path d="M{" L".join(points)}" stroke-opacity="{light:.3f}"/>')
    return "".join(out)


def sparks(width, top, bottom, count, seed, size):
    rnd = random.Random(seed)
    return "".join(
        f'<circle cx="{rnd.uniform(0, width):.1f}" cy="{rnd.uniform(top, bottom):.1f}" r="{size * rnd.uniform(0.4, 1.3):.2f}" fill="#fff" opacity="{rnd.uniform(0.25, 0.95):.2f}"/>'
        for _ in range(count)
    )


COLOURS = """<linearGradient id="night" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#0b1c46"/><stop offset="0.25" stop-color="#0c2f6f"/><stop offset="0.42" stop-color="#0d3c88"/><stop offset="0.56" stop-color="#0c3a83"/><stop offset="0.76" stop-color="#082152"/><stop offset="1" stop-color="#05102b"/></linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.42" r="0.55"><stop offset="0" stop-color="#5db4ff" stop-opacity="0.75"/><stop offset="1" stop-color="#5db4ff" stop-opacity="0"/></radialGradient>
    <linearGradient id="shell" gradientUnits="userSpaceOnUse" x1="60" y1="50" x2="180" y2="180"><stop offset="0" stop-color="#ffffff"/><stop offset="0.55" stop-color="#f1f6ff"/><stop offset="1" stop-color="#b9d0f2"/></linearGradient>
    <linearGradient id="gloss" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.34"/><stop offset="1" stop-color="#fff" stop-opacity="0.03"/></linearGradient>
    <linearGradient id="letters" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfe2ff"/></linearGradient>"""


def console(gap):
    """The mark, lit: the disc slot and the lamp shine blue."""
    lit = mark("url(#shell)", gap).split("</g>")[0].split("\n", 1)[1] + "</g>"
    return lit + """
  <rect x="112" y="141.7" width="64" height="4" rx="2" fill="#1f7bff"/>
  <rect x="56" y="152" width="9" height="5" rx="1.5" fill="#0d3f8f"/>
  <rect x="69" y="152" width="9" height="5" rx="1.5" fill="#0d3f8f"/>
  <circle cx="180" cy="117" r="3" fill="#1f7bff"/>
  <circle cx="171" cy="117" r="2.2" fill="#0d3f8f"/>"""


def menu_picture():
    """320 x 176: what the PS3 shows in its Game column."""
    path, width = name(29)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 176" width="320" height="176">
  <defs>
    {COLOURS}
    <clipPath id="tile"><rect width="320" height="176" rx="15"/></clipPath>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="3.2"/></filter>
  </defs>
  <g clip-path="url(#tile)">
    <rect width="320" height="176" fill="url(#night)"/>
    <rect width="320" height="176" fill="url(#glow)"/>
    <g fill="none" stroke="#cfe6ff" stroke-width="0.9">{silk(320, 98, 40, 34, 11, 0.42)}</g>
    {sparks(320, 10, 150, 26, 5, 0.9)}
    <g transform="translate(71 -25) scale(0.68)">
      <g filter="url(#soft)" opacity="0.55" transform="translate(0 7)">{mark("#020a1f", "#020a1f")}</g>
      {console("#0d3f8f")}
    </g>
    <path transform="translate({160 - width / 2:.1f} 133)" fill="#020a1f" fill-opacity="0.55" filter="url(#soft)" d="{path}"/>
    <path transform="translate({160 - width / 2:.1f} 130)" fill="url(#letters)" d="{path}"/>
    <path d="M0 0 H320 V44 C220 66 100 66 0 44 Z" fill="url(#gloss)" opacity="0.55"/>
  </g>
  <rect x="1" y="1" width="318" height="174" rx="14" fill="none" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.6"/>
</svg>
"""


def menu_background():
    """1920 x 1080: the whole screen while PS3Upload is chosen. The menu's own words are on the left and in the middle."""
    path, width = name(74)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080">
  <defs>
    {COLOURS}
    <filter id="soft" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="5"/></filter>
  </defs>
  <rect width="1920" height="1080" fill="url(#night)"/>
  <g fill="none" stroke="#bcdcff" stroke-width="2">{silk(1920, 690, 210, 60, 4, 0.2)}</g>
  {sparks(1920, 420, 980, 70, 9, 2.4)}
  <g transform="translate(1230 400) scale(2)">
    <g filter="url(#soft)" opacity="0.5" transform="translate(0 7)">{mark("#020a1f", "#020a1f")}</g>
    {console("#0d3f8f")}
  </g>
  <path transform="translate({1490 - width / 2:.1f} 800)" fill="url(#letters)" d="{path}"/>
</svg>
"""


def png(svg, to, width):
    with tempfile.NamedTemporaryFile("w", suffix=".svg") as f:
        f.write(svg)
        f.flush()
        subprocess.run(["rsvg-convert", f.name, "-w", str(width), "-o", str(to)], check=True)


def main():
    b = ROOT / "branding"
    (b / "icon.svg").write_text(icon(BLACK, WHITE))
    (b / "icon-dark.svg").write_text(icon(WHITE, BLACK))
    (b / "logo.svg").write_text(logo(BLACK, WHITE))
    (b / "logo-dark.svg").write_text(logo(WHITE, BLACK))
    (ROOT / "client/public/icon.svg").write_text(icon(BLACK, WHITE))
    png(menu_picture(), ROOT / "ps3/setup/ICON0.PNG", 320)
    (ROOT / "ps3/setup/files").mkdir(exist_ok=True)
    png(menu_background(), ROOT / "ps3/setup/files/PIC1.PNG", 1920)
    logo_png = f'<rect x="24" y="44" width="100%" height="100%" rx="20" fill="{WHITE}"/>'
    png(logo(BLACK, WHITE).replace("\n  <ellipse", f"\n  {logo_png}\n  <ellipse", 1), ROOT / "logo.png", 1000)
    png(icon(BLACK, WHITE), ROOT / "site/assets/logo.png", 160)
    png(icon(BLACK, WHITE), ROOT / "site/assets/favicon.png", 64)
    # Square and without see-through corners: the phone rounds them itself.
    png(icon(BLACK, WHITE).replace(' rx="58"', ""), ROOT / "site/assets/apple-touch-icon.png", 180)
    png(menu_bar(), ROOT / "client/src-tauri/icons/menu-bar.png", 44)
    with tempfile.TemporaryDirectory() as t:
        png(icon(BLACK, WHITE), f"{t}/icon.png", 1024)
        subprocess.run(["npx", "tauri", "icon", f"{t}/icon.png", "-o", f"{t}/out"], cwd=ROOT / "client", check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        icons = ROOT / "client/src-tauri/icons"
        for old in icons.iterdir():
            if old.is_file() and old.name != "menu-bar.png":
                old.write_bytes((pathlib.Path(t) / "out" / old.name).read_bytes())
        for phone in ("android", "ios"):
            shutil.rmtree(icons / phone, ignore_errors=True)
            shutil.copytree(f"{t}/out/{phone}", icons / phone)


if __name__ == "__main__":
    main()
