#!/usr/bin/env python3
"""The Play page's side of the engine, our real helper and plugin, and Emutron's pretend Remote Play.

    make -C ps3 && (cd engine && cargo build) && python3 tests/pretend_play.py [TESTS]

Needs ../emutron (its old name ../console-testbed works too, or TESTBED). The tests run side by side, about 50 s. Nothing here reaches a real console.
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
sys.path[:0] = [os.environ.get("TESTBED") or next((str(d) for d in (ROOT.parent / "emutron", ROOT.parent / "console-testbed") if d.is_dir()), ""), str(ROOT / "ps3/test")]
import test_play  # noqa: E402
from consoles.ps3_play import Device, RemotePlay, settings_file  # noqa: E402

ME = Device(3, 0, b"\2\0\0\1\2\3", os.urandom(16), os.urandom(16))
# The protocol's fixed numbers: the test bed has none of its own.
SOURCE = (ROOT / "engine/crates/ps3upload-core/src/premo.rs").read_text()
MASKS = {"key": bytes.fromhex("".join(re.findall(r"0x(..)", SOURCE.split("const KEY_MASK")[1].split("];")[0]))),
         **{n: bytes.fromhex(x.replace("\\x", "")) for n, x in re.findall(r'\("(\w+)", \*b"((?:\\x..){16})"\)', SOURCE)}}
REST = [0, 0, 0, 128, 128, 128, 128]


FILM = (ROOT / "client/src/fixtures/moving.m4v").read_bytes()


class Play(test_play.Whole):
    test_controller = test_picture = None  # those are in ps3/test

    def play(self, devices=(ME,), **settings):
        (self.root / "ps3/dev_flash2/etc/xRegistry.sys").write_bytes(settings_file(devices))
        self.rp = RemotePlay(list(devices), self.helper + 3, masks=MASKS, **settings).start()
        self.addCleanup(self.rp.stop)
        page = self.page(True)
        page.s.settimeout(70)  # nothing comes while the engine waits for a game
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

    def pictures(self, kinds=(1, 2)):
        return [x for x in self.got if isinstance(x, bytes) and x[0] in kinds]

    def test_the_large_picture(self):
        at = [m.start() for m in re.finditer(b"\0\0\1\xb6", FILM)]
        film = [FILM[a:b] for a, b in zip([0, *at[1:]], [*at[1:], None])]
        film = [p + bytes(-len(p) % 16) for p in film]  # as the PS3 fills them up
        page = self.play(large=film)
        self.until(lambda: len(self.pictures((5, 6))) > 40)
        got = self.pictures((5, 6))
        self.assertEqual(self.rp.wish, ("M4HD", "720x480"))
        self.assertEqual([x[5:] for x in got[:36]], film * 3)
        self.assertEqual([x[0] for x in got[:12]], [6, *[5] * 8, 6, 5, 5])
        self.assertEqual((self.pictures(), self.said("error")), ([], []))
        self.assertFalse([x for x in self.rp.log if "bitrate" in x], self.rp.log)
        page.close()

    def said(self, kind):
        return [x for x in self.got if isinstance(x, dict) and x["type"] == kind]

    def test_stays_clean(self):
        page = self.play(damaged_after_s=20.5, has_large=False)  # the small picture: the engine itself knows when
        time.sleep(46)
        page.close()
        self.until(lambda: self.rp.log[-1] == "good-bye")
        self.assertEqual(self.said("ready"), [{"type": "ready", "picture": True, "why": None}])
        self.assertEqual((self.rp.sessions, len(self.said("reset")), self.said("error")), (3, 2, []))
        self.assertNotIn("video: a damaged picture", self.rp.log)
        self.assertFalse([x for x in self.rp.log if "refused" in x], self.rp.log)
        self.assertEqual(self.rp.bitrate, 1024000)  # asked for, also after the first request was dropped
        self.assertTrue(all(x[5:] in self.rp.video for x in self.pictures()))
        self.assertTrue(all(x[5:] in self.rp.audio for x in self.got if isinstance(x, bytes) and x[0] == 3))
        times = [t for x, t in zip(self.got, self.at) if isinstance(x, bytes) and x[0] < 3]
        gap = max(b - a for a, b in zip(times, times[1:]))
        print(f"longest pause in the picture: {gap:.2f} s")
        self.assertLess(gap, 0.6)

    def test_a_new_session_when_it_is_time(self):
        """The large picture: at once when the page says it is damaged, else in a quiet moment after 21 s."""
        at = [m.start() for m in re.finditer(b"\0\0\1\xb6", FILM)]
        film = [FILM[a:b] for a, b in zip([0, *at[1:]], [*at[1:], None])]
        page = self.play(large=[p + bytes(-len(p) % 16) for p in film])
        self.until(lambda: len(self.pictures((5, 6))) > 10)
        page.send("again")  # too early: that is about the one before
        time.sleep(4)
        self.assertEqual(self.rp.sessions, 1)
        page.send("again")
        self.until(lambda: self.said("reset"), 3)
        began = time.monotonic()
        page.send("again")
        time.sleep(2)
        self.assertEqual(self.rp.sessions, 2)
        # Somebody plays: no pause now.
        while time.monotonic() - began < 24:
            page.send(bytes([0, 0x40 * (int(time.monotonic() * 4) % 2), 0, *REST[3:]]))
            time.sleep(0.1)
        self.assertEqual(self.rp.sessions, 2)
        # Something is held, for long.
        page.send(bytes([0, 0x40, 0, *REST[3:]]))
        time.sleep(2.5)
        self.assertEqual(self.rp.sessions, 2)
        page.send(bytes(REST))
        self.until(lambda: self.rp.sessions == 3, 4)
        self.assertEqual(self.said("error"), [])
        page.close()

    def test_a_game_starts(self):
        page = self.play(has_large=False)
        self.until(lambda: len(self.pictures()) > 100)
        self.rp.hang_up()
        self.until(lambda: self.said("reset"))
        n = len(self.pictures())
        self.until(lambda: len(self.pictures()) > n + 60)
        page.send(bytes([0, 0x40, 0, *REST[3:]]))
        self.until(lambda: self.rp.pads[-1]["buttons"] == (0, 0x40))
        self.assertEqual(self.said("error"), [])
        # One that takes long to start: Remote Play is gone meanwhile.
        resets = len(self.said("reset"))
        self.rp.stop()
        self.until(lambda: self.said("waiting"))
        time.sleep(12)
        self.assertEqual(self.said("error"), [])
        self.rp.start()
        self.until(lambda: len(self.said("reset")) > resets)
        n = len(self.pictures())
        self.until(lambda: len(self.pictures()) > n + 60)
        page.close()

    def test_the_person_leaves(self):
        """Remote Play is closed on the PS3: it could be a game that starts, so the engine waits 45 s."""
        self.play(has_large=False)
        self.until(lambda: self.pictures())
        time.sleep(3)
        left = time.monotonic()
        self.rp.stop()
        self.until(lambda: self.said("error"), 60)
        self.assertGreater(time.monotonic() - left, 40)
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

    def test_the_ps3_keeps_ending_it(self):
        self.play(has_large=False)
        for n in range(1, 7):
            self.until(lambda: self.rp.sessions >= n and self.rp.now and len(self.pictures()) > 5, 20)
            time.sleep(1.2)
            self.rp.hang_up()
        self.until(lambda: self.said("error"))
        self.assertIn("keeps ending", self.said("error")[0]["text"])
        self.assertEqual(self.rp.sessions, 6)
        time.sleep(3)
        self.assertEqual(self.rp.sessions, 6)

    def test_a_game_ends_by_itself(self):
        """Somebody closed it with the PS button: the PS3 is left alone until it is back."""
        self.play(has_large=False, exec_mode="GAME")
        self.until(lambda: self.rp.sessions == 2, 30)  # one of ours in between, for a clean picture
        time.sleep(3)
        n = self.rp.sessions
        self.rp.hang_up()
        began = time.monotonic()
        self.until(lambda: self.said("waiting"), 3)
        self.until(lambda: self.rp.sessions > n, 20)
        self.assertGreater(time.monotonic() - began, 9)
        self.assertEqual(self.said("error"), [])

    def test_a_game_is_closed(self):
        """What plays ends before the game is closed, and nobody connects until that is over."""
        ps3 = self.root / "ps3"
        self.play(has_large=False)
        self.until(lambda: len(self.pictures()) > 10)
        for name in ("game_plugin", "started"):
            (ps3 / name).touch()
        answer = []
        closing = threading.Thread(target=lambda: answer.append(self.ask(f"/consoles/{self.id}/close", {})))
        closing.start()
        self.until(lambda: self.said("closing"))
        page = self.page(True)  # as the app does it, too early
        page.s.settimeout(70)
        self.until(lambda: ["EXIT", "0"] in self.lines, 25)
        self.assertFalse(self.rp.now, "a session while the game was closed")
        self.assertEqual((self.rp.sessions, self.rp.log[-1]), (1, "good-bye"))
        closing.join(30)
        self.assertEqual(answer, [{}])
        gone = time.monotonic()
        self.assertEqual(page.next(), {"type": "ready", "picture": True, "why": None})
        self.assertGreater(time.monotonic() - gone, 2.5, "before all of the menu was back")
        page.close()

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
        self.play(has_large=False)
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
