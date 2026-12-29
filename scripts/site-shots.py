#!/usr/bin/env python3
"""Takes the website's pictures of the app, with games that do not exist:

    make -C ps3 && (cd client && npm run build) && (cd engine && cargo build) && python3 scripts/site-shots.py [NAME...]

The real page, engine and helper run against Emutron's pretend PS3 (TESTBED, else ../emutron or ../console-testbed). The
games' pictures and the browser driver come from PS5Upload (PS5UPLOAD, else ../ps5upload). Needs Chrome, ffmpeg and
Pillow. Writes site/assets/shots/*.webp, the picture for links (site/assets/og.jpg) and GitHub's
(branding/social-preview.png, which its owner uploads in the repository's Settings), in about a minute.
"""
import io
import os
import pathlib
import re
import subprocess
import sys
import unittest

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
PS5 = pathlib.Path(os.environ.get("PS5UPLOAD", ROOT.parent / "ps5upload"))
ART = PS5 / "client/site-shots/art"
OUT = ROOT / "site/assets/shots"
sys.path.insert(0, str(ROOT / "tests"))
import pretend_play as pretend  # noqa: E402

sys.path.insert(0, str(ROOT / "ps3/test"))
from pretend_disc import ps3_disc, sfo  # noqa: E402

# title, ID, version, picture, where its top edge is, MB
GAMES = [("Neon Drift", "NPUB90001", "01.02", "PPSA90001", 40, 3480), ("Copper Canyon", "NPUB90002", "01.00", "PPSA90011", 20, 1210),
         ("Skyward Isles", "NPEB90003", "01.10", "PPSA90002", 30, 6920), ("Clockwork Garden", "BLUS90004", "01.03", "PPSA90009", 40, 14300),
         ("Frostline", "NPUB90005", "02.00", "PPSA90006", 40, 8650), ("Pocket Galaxy", "NPUB90006", "01.00", "PPSA90005", 50, 740),
         ("Midnight Tram", "NPEB90007", "01.05", "CUSA90014", 40, 2170), ("Ember Knights", "BLES90008", "01.01", "CUSA90007", 40, 11800),
         ("Kite Season", "NPUB90009", "01.00", "PPSA90012", 40, 960)]
DISCS = [("Paper Harbor", "BLES90021", "PPSA90004", 40, 7420), ("Velvet Comet", "BLUS90022", "PPSA90003", 40, 18900)]
SAVES = [("Clockwork Garden", "BLUS90004", "The greenhouse", "Chapter 4", 3), ("Frostline", "NPUB90005", "Base camp", "Day 12", 4),
         ("Ember Knights", "BLES90008", "Castle gate", "Level 18", 7), ("Pocket Galaxy", "NPUB90006", "Third moon", "61 %", 5)]


def picture(art, top, to):
    Image.open(ART / f"{art}.png").convert("RGB").crop((0, top, 512, top + 282)).save(to)


def fill(drive):
    for title, name, version, art, top, size in GAMES:
        d = drive / "game" / name
        (d / "USRDIR").mkdir(parents=True)
        with open(d / "USRDIR/data", "wb") as f:
            f.truncate(size << 20)  # takes no room here
        (d / "USRDIR/EBOOT.BIN").write_bytes(b"SCE\0")
        (d / "PARAM.SFO").write_bytes(sfo(APP_VER=version, CATEGORY="HG", PS3_SYSTEM_VER="03.5500", TITLE=title, TITLE_ID=name))
        picture(art, top, d / "ICON0.PNG")
        Image.open(ART / f"{art}.png").convert("RGB").crop((0, top, 512, top + 288)).resize((1280, 720), Image.LANCZOS).save(d / "PIC1.PNG")
    (drive / "PS3ISO").mkdir()
    for title, name, art, top, size in DISCS:
        icon = io.BytesIO()
        Image.open(ART / f"{art}.png").convert("RGB").crop((0, top, 512, top + 282)).resize((320, 176), Image.LANCZOS).save(icon, "PNG")
        with open(drive / "PS3ISO" / f"{title} [{name}].iso", "wb") as f:
            f.write(ps3_disc(title, name, icon.getvalue()))
            f.truncate(size << 20)
    for title, name, sub, detail, n in SAVES:
        d = drive / "home/00000001/savedata" / f"{name}-SAVE{n}"
        d.mkdir(parents=True)
        (d / "PARAM.SFO").write_bytes(sfo(CATEGORY="SD", TITLE=title, SUB_TITLE=sub, DETAIL=detail))
        art, top = next((a, t) for _, g, _, a, t, _ in GAMES if g == name)
        picture(art, top, d / "ICON0.PNG")
        (d / "DATA.BIN").write_bytes(b"\0" * (n << 18))
    for name in ("music", "packages", "photo", "video", "tmp"):
        (drive / name).mkdir(exist_ok=True)
    (drive / "photo/2026").mkdir()
    for n, (_, _, _, art, top, _) in enumerate(GAMES[:6]):
        Image.open(ART / f"{art}.png").convert("RGB").crop((0, top, 512, top + 288)).resize((960, 540), Image.LANCZOS).save(drive / "photo/2026" / f"Screenshot {n + 1}.jpg", quality=80)
    with open(drive / "video/Holidays.mp4", "wb") as f:
        f.truncate(310 << 20)
    for name, size in (("Kite Season.pkg", 734 << 20), ("Pocket Galaxy 1.0.pkg", 1240 << 20)):
        with open(drive / "packages" / name, "wb") as f:
            f.truncate(size)


def video():
    """The made-up game as a PS3 sends its large picture: MPEG-4, 720x480 points that are higher than wide, a whole one each second.
    A picture has at most 64 KB there."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-loop", "1", "-t", "2", "-r", "30", "-i", str(ART / "stream.png"), "-vf", "scale=720:480", "-c:v", "mpeg4",
                          "-pix_fmt", "yuv420p", "-qscale:v", "4", "-g", "30", "-bf", "0", "-threads", "1", "-slices", "1", "-f", "m4v", "-"], capture_output=True, check=True).stdout
    at = [m.start() for m in re.finditer(b"\0\0\1\xb6", raw)]
    heads = [raw.rfind(b"\0\0\1\xb0", 0, x) for x in at]  # what comes before a whole picture belongs to it
    starts = [h if h >= 0 and (i == 0 or h > at[i - 1]) else x for i, (h, x) in enumerate(zip(heads, at))]
    return [raw[x:y] for x, y in zip(starts, [*starts[1:], None])]


class Shots(pretend.test_play.Whole):
    test_controller = test_picture = None

    def test_shots(self):
        ps3 = self.root / "ps3"
        fill(ps3 / "dev_hdd0")
        (ps3 / "dev_usb000").mkdir()
        (ps3 / "dev_flash2/etc/xRegistry.sys").write_bytes(pretend.settings_file([pretend.ME]))
        play = pretend.RemotePlay([pretend.ME], self.helper + 3, masks=pretend.MASKS, large=video()).start()
        self.addCleanup(play.stop)
        send = self.root / "Downloads"
        send.mkdir()
        for name, size in (("Lumen Trail.pkg", 96 << 20), ("Tidal Run.pkg", 58 << 20)):
            (send / name).write_bytes(os.urandom(1 << 20) * (size >> 20))
        raw = self.root / "raw"
        raw.mkdir()
        env = {**os.environ, "NODE_PATH": str(PS5 / "client/node_modules")}
        subprocess.run(["node", str(ROOT / "scripts/site-shots.cjs"), f"http://127.0.0.1:{self.port}", str(raw), str(send), *NAMES], env=env, timeout=180, check=True)
        OUT.mkdir(parents=True, exist_ok=True)
        for file in sorted(raw.glob("*.png")):
            im = Image.open(file).convert("RGB")
            if im.width > im.height and im.width > 1600:
                im = im.resize((1600, round(im.height * 1600 / im.width)), Image.LANCZOS)
            im.save(OUT / f"{file.stem}.webp", quality=84, method=6)
            if file.stem == "home-dark":
                im.resize((1200, 750), Image.LANCZOS).save(ROOT / "site/assets/og.jpg", quality=88)
            print(file.stem, im.size, (OUT / f"{file.stem}.webp").stat().st_size // 1024, "KiB")
        page = (ROOT / "branding/social-preview.html").as_uri()
        shoot = "(async()=>{const b=await require('playwright').chromium.launch({channel:'chrome'});const p=await b.newPage({viewport:{width:1280,height:640}});await p.goto(process.argv[1]);await p.waitForTimeout(500);await p.screenshot({path:process.argv[2]});await b.close()})()"
        subprocess.run(["node", "-e", shoot, page, str(ROOT / "branding/social-preview.png")], env=env, timeout=60, check=True)


NAMES = sys.argv[1:]
if __name__ == "__main__":
    unittest.main(argv=["site-shots", "Shots.test_shots"])
