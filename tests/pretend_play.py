#!/usr/bin/env python3
"""The Play page's side of the engine, our real helper and plugin, and console-testbed's pretend Remote Play.

    make -C ps3 && (cd engine && cargo build) && python3 tests/pretend_play.py [TESTS]

Needs ../console-testbed (or TESTBED). The tests run side by side, about 50 s. Nothing here reaches a real console.
"""
import os
import pathlib
import re
import subprocess
import sys
import threading
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [os.environ.get("TESTBED", str(ROOT.parent / "console-testbed")), str(ROOT / "ps3/test")]
import test_play  # noqa: E402
from consoles.ps3_play import Device, RemotePlay, settings_file  # noqa: E402

ME = Device(3, 0, b"\2\0\0\1\2\3", os.urandom(16), os.urandom(16))
# The protocol's fixed numbers: the test bed has none of its own.
SOURCE = (ROOT / "engine/crates/ps3upload-core/src/premo.rs").read_text()
MASKS = {"key": bytes.fromhex("".join(re.findall(r"0x(..)", SOURCE.split("const KEY_MASK")[1].split("];")[0]))),
         **{n: bytes.fromhex(x.replace("\\x", "")) for n, x in re.findall(r'\("(\w+)", \*b"((?:\\x..){16})"\)', SOURCE)}}
REST = [0, 0, 0, 128, 128, 128, 128]


class Play(test_play.Whole):
    test_controller = test_picture = None  # those are in ps3/test

    def play(self, devices=(ME,), **settings):
        (self.root / "ps3/dev_flash2/etc/xRegistry.sys").write_bytes(settings_file(devices))
        self.rp = RemotePlay(list(devices), self.helper + 3, masks=MASKS, **settings).start()
        self.addCleanup(self.rp.stop)
        page = self.page(True)
        self.got, self.at = [], []

        def read():
            try:
                while True:
                    self.got.append(page.next())
                    self.at.append(time.monotonic())
            except (OSError, ValueError, IndexError):
                pass
        threading.Thread(target=read, daemon=True).start()
        return page

    def until(self, what, seconds=15):
        end = time.monotonic() + seconds
        while not what():
            self.assertLess(time.monotonic(), end, (self.rp.log[-12:], [x for x in self.got if isinstance(x, dict)]))
            time.sleep(0.02)

    def pictures(self):
        return [x for x in self.got if isinstance(x, bytes) and x[0] in (1, 2)]

    def said(self, kind):
        return [x for x in self.got if isinstance(x, dict) and x["type"] == kind]

    def test_stays_clean(self):
        page = self.play(damaged_after_s=20.5)
        time.sleep(46)
        page.close()
        self.until(lambda: self.rp.log[-1] == "good-bye")
        self.assertEqual(self.said("ready"), [{"type": "ready", "picture": True, "why": None}])
        self.assertEqual((self.rp.sessions, len(self.said("reset")), self.said("error")), (3, 2, []))
        self.assertNotIn("video: a damaged picture", self.rp.log)
        # A real PS3 takes the wish for a better picture (2026-12-26); this one may not know it, and plays on.
        self.assertFalse([x for x in self.rp.log if "refused" in x and "/ctrl" not in x], self.rp.log)
        self.assertTrue(all(x[5:] in self.rp.video for x in self.pictures()))
        self.assertTrue(all(x[5:] in self.rp.audio for x in self.got if isinstance(x, bytes) and x[0] == 3))
        times = [t for x, t in zip(self.got, self.at) if isinstance(x, bytes) and x[0] < 3]
        gap = max(b - a for a, b in zip(times, times[1:]))
        print(f"longest pause in the picture: {gap:.2f} s")
        self.assertLess(gap, 0.6)

    def test_a_game_starts(self):
        page = self.play()
        self.until(lambda: len(self.pictures()) > 100)
        self.rp.hang_up()
        self.until(lambda: self.said("reset"))
        n = len(self.pictures())
        self.until(lambda: len(self.pictures()) > n + 60)
        page.send(bytes([0, 0x40, 0, *REST[3:]]))
        self.until(lambda: self.rp.pads[-1]["buttons"] == (0, 0x40))
        self.assertEqual(self.said("error"), [])
        # The person leaves Remote Play on the PS3.
        self.rp.stop()
        self.until(lambda: self.said("error"))
        self.assertIn("Start it there", self.said("error")[0]["text"])

    def test_opens_it_on_the_ps3(self):
        ps3 = self.root / "ps3"
        (ps3 / "dev_flash2/etc/xRegistry.sys").write_bytes(settings_file([ME]))
        self.rp = RemotePlay([ME], self.helper + 3, masks=MASKS)
        self.addCleanup(lambda: self.rp.stop() if hasattr(self.rp, "tcp") else None)

        def menu():  # its Remote Play answers a little after the page is there
            while not (ps3 / "premo_plugin").exists():
                time.sleep(0.05)
            time.sleep(1)
            ready = time.monotonic() + 1.5

            class Deaf(dict):  # seen on a real PS3: at first it takes connections but hears no search
                def __setitem__(self, who, at):
                    if at > ready:
                        super().__setitem__(who, at)
            self.rp.searched = Deaf()
            self.rp.start()
        threading.Thread(target=menu, daemon=True).start()
        page = self.page(True)
        self.assertEqual(page.next(), {"type": "ready", "picture": True, "why": None})
        self.assertTrue([x for x in self.rp.log if "80029841" in x], self.rp.log)
        page.close()
        end = time.monotonic() + 15
        while (ps3 / "premo_plugin").exists():  # and closed again
            self.assertLess(time.monotonic(), end)
            time.sleep(0.05)

    def test_ps_button(self):
        page = self.play()
        self.until(lambda: self.rp.pads)
        page.send(bytes([0, 0, 1, *REST[3:]]))
        self.until(lambda: any(p["home"] for p in self.rp.pads))
        page.send(bytes(REST))
        page.send(bytes([0, 0, 0, 1, 2, 3, 4]))
        self.until(lambda: self.rp.pads[-1]["left"] == (1, 2) and self.rp.pads[-1]["right"] == (3, 4))
        self.assertEqual(sum(p["home"] for p in self.rp.pads), 1)

    def test_another_device_plays(self):
        self.play(devices=[ME, ME._replace(slot=4, id=os.urandom(16))])
        self.until(lambda: self.said("ready"))
        self.rp.sessions = 0
        other = self.page(True)
        self.assertIn("Another computer", other.next()["text"])
        self.assertEqual(self.said("error"), [])

    def test_closed_in_the_middle(self):
        self.play()
        self.until(lambda: len(self.pictures()) > 30)
        self.start_engine()
        self.assertTrue(self.rp.now)  # the PS3 still has it
        page = self.page(True)
        self.assertEqual(page.next(), {"type": "ready", "picture": True, "why": None})

    def test_a_session_nobody_ended(self):
        (self.root / "ps3/dev_flash2/etc/xRegistry.sys").write_bytes(settings_file([ME]))
        self.rp = RemotePlay([ME], self.helper + 3, masks=MASKS).start()
        self.addCleanup(self.rp.stop)
        self.rp.now = {"id": "1", "auth": "", "end": ""}
        self.assertIn("another device", self.page(True).next()["why"])


if __name__ == "__main__":
    if sys.argv[1:2] == ["-one"]:
        sys.argv[1:] = [f"Play.{sys.argv[2]}"]
        unittest.main()
    names = sys.argv[1:] or [n for n in dir(Play) if n.startswith("test_") and getattr(Play, n)]
    running = [(n, subprocess.Popen([sys.executable, __file__, "-one", n], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)) for n in names]
    bad = 0
    for n, p in running:
        out = p.communicate()[0]
        bad += p.returncode != 0
        print(f"{'FAILED' if p.returncode else 'ok    '} {n}\n" + (out if p.returncode else "".join(f"       {x}\n" for x in out.splitlines() if x.startswith("longest"))), end="")
    print(f"{len(names) - bad} of {len(names)} passed")
    sys.exit(bad > 0)
