#!/usr/bin/env python3
"""Makes every PS3Upload logo from the mark below, in the style of PS4Upload's and PS5Upload's: the console
as a black shape with white gaps, and the name in Titan One (branding/fonts, SIL Open Font License).

    branding/icon.svg, icon-dark.svg, logo.svg, logo-dark.svg    the masters
    client/public/icon.svg, client/src-tauri/icons/*             the app
    ps3/setup/ICON0.PNG                                          the PS3's menu
    logo.png                                                     the README

Needs rsvg-convert (brew install librsvg) and fontTools, and client/node_modules for the app's icons:

    python3 scripts/brand-assets.py
"""
import pathlib
import shutil
import subprocess
import tempfile

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
BLACK, WHITE = "#141416", "#ffffff"


def mark(ink, paper):
    """Drawn in 34..226 x 60..180, like PS4Upload's."""
    return f"""<ellipse cx="131" cy="182" rx="94" ry="3.5" fill="{ink}" opacity="0.9"/>
  <g fill="{ink}">
    <path d="M34 94 C74 73 156 73 196 94 L226 70 C186 49 104 49 64 70 Z"/>
    <path d="M34 101 C74 80 156 80 196 101 L196 117 L34 117 Z"/>
    <path d="M201 100 L226 80 L226 97 L201 117 Z"/>
    <path d="M34 123 L196 123 L196 149 L34 149 Z"/>
    <path d="M201 122 L226 102 L226 128 L201 148 Z"/>
    <path d="M46 155 L186 155 L180 170 L52 170 Z"/>
    <path d="M192 160 L216 141 L211 152 L187 171 Z"/>
  </g>
  <rect x="104" y="134.3" width="66" height="3.4" rx="1.7" fill="{paper}"/>
  <circle cx="183" cy="136" r="2.4" fill="{paper}"/>
  <circle cx="46" cy="136" r="2" fill="{paper}"/>
  <circle cx="54" cy="136" r="2" fill="{paper}"/>"""


def icon(ink, paper):
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect width="256" height="256" rx="58" fill="{paper}"/>
  <g transform="translate(0 8)">
  {mark(ink, paper)}
  </g>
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


def menu_picture():
    """320 x 176: what the PS3 shows in its Game column, on a dark tile that stands out from any theme."""
    path, width = name(30)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 176" width="320" height="176">
  <rect x="1" y="1" width="318" height="174" rx="16" fill="{BLACK}" stroke="#ffffff" stroke-opacity="0.18" stroke-width="2"/>
  <g transform="translate(60 -31) scale(0.77)">
  {mark(WHITE, BLACK)}
  </g>
  <path transform="translate({160 - width / 2:.1f} 126)" fill="{WHITE}" d="{path}"/>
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
    logo_png = f'<rect x="24" y="44" width="100%" height="100%" rx="20" fill="{WHITE}"/>'
    png(logo(BLACK, WHITE).replace("\n  <ellipse", f"\n  {logo_png}\n  <ellipse", 1), ROOT / "logo.png", 1000)
    with tempfile.TemporaryDirectory() as t:
        png(icon(BLACK, WHITE), f"{t}/icon.png", 1024)
        subprocess.run(["npx", "tauri", "icon", f"{t}/icon.png", "-o", f"{t}/out"], cwd=ROOT / "client", check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        icons = ROOT / "client/src-tauri/icons"
        for old in icons.iterdir():
            if old.is_file():
                old.write_bytes((pathlib.Path(t) / "out" / old.name).read_bytes())
        for phone in ("android", "ios"):
            shutil.rmtree(icons / phone, ignore_errors=True)
            shutil.copytree(f"{t}/out/{phone}", icons / phone)


if __name__ == "__main__":
    main()
