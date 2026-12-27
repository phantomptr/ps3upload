#!/usr/bin/env python3
"""The play plugin's source on this computer: python3 ps3/test/test_play.py (needs only a C compiler).

With engine/ built (cargo build) also the whole way from the page to the plugin, with a pretend Remote Play."""
import base64
import io
import json
import os
import pathlib
import random
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

from PIL import Image  # python3-pil

HERE = pathlib.Path(__file__).resolve().parent


def settings(entries):
    """A PS3's settings file: [(name, type, value)]; a value of None: the name alone."""
    names, values = bytearray(), bytearray()
    for name, kind, value in entries:
        if value is not None:
            values += b"\x6a\0" + len(names).to_bytes(2, "big") + b"\0\0" + len(value).to_bytes(2, "big") + bytes([kind]) + value + b"\0"
        names += b"\x25\xa0" + len(name).to_bytes(2, "big") + b"\0" + name.encode() + b"\0"
    end = b"\xaa\xbb\xcc\xdd\xee"
    # The 16 bytes at 0xFFF0 are the key-table footer: a fixed record then the value table at 0x10000.
    footer = bytes.fromhex("4d26007a4d2600620004000000000000")
    return (b"\xbc\xad\xad\xbc".ljust(16, b"\0") + names + end).ljust(0xFFF0, b"\0") + (footer + values + end).ljust(0x10010, b"\0")


MAC, ID, KEY = b"\2\0\0\1\2\3", bytes(range(16)), bytes(range(100, 116))


def device(slot, kind=0, mac=MAC, id=ID, key=KEY, name=b"PSP\0"):
    base = f"/setting/premo/psp0{slot}/"
    return [(base + "nickname", 2, name), (base + "macAddress", 2, mac), (base + "id", 2, id), (base + "keyType", 1, bytes([0, 0, 0, kind])), (base + "key", 2, key)]


OURS = b"PS3Upload\0"


def nobody(slot, name=bytes(10)):
    return device(slot, 0, bytes(6), bytes(16), bytes(16), name)


def empty(slot):
    """A slot as a PS3 makes it before its first pairing: the fields exist, with zero-length bytes."""
    base = f"/setting/premo/psp0{slot}/"
    return [(base + "nickname", 2, b""), (base + "macAddress", 2, b""), (base + "id", 2, b""),
            (base + "keyType", 1, bytes([0, 0, 0, 0])), (base + "key", 2, b"")]


ACCOUNTS = [(f"/setting/user/{i:08}/npaccount/password", 2, b"a secret\0") for i in range(900)]


def cut_off(port):
    """Connects and cuts it off at once, like a port check: the PS3's accept then fails."""
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    s.close()


class Play(unittest.TestCase):
    SCREENS = {"test_a_small_screen": "720 480 3072 4096", "test_an_odd_screen": "1920 1080 7680 268435000", "test_every_point_in_720p": "1280 720 5120 4096"}
    POINTS = {"test_every_point_comes_in_turn": "3", "test_every_point_in_720p": "2"}

    def picture(self, width, height, step, during=b""):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        self.addCleanup(s.close)
        f = s.makefile("rb")
        self.addCleanup(f.close)
        f.readline()
        s.sendall(b"SCREEN\n")
        firsts = []
        for _ in range(3):  # the next one is asked for while this one comes
            head = f.readline().split()
            firsts.append(int(head[3]))
            self.assertEqual(head[:3], [b"SCREEN", b"%d" % width, b"%d" % height])
            if len(firsts) < 3:
                s.sendall(b"SCREEN\n" + during)
            jpeg = b""
            while n := struct.unpack(">H", f.read(2))[0]:
                jpeg += f.read(n)
            got = Image.open(io.BytesIO(jpeg)).convert("RGB")
            self.assertEqual(got.size, (width, height // 2))
            self.assertLess(len(jpeg), width * height // 5)
            for y in range(0, height // 2, 5):
                for x in range(0, width, 11):
                    if abs(x - width // 2) < 16:
                        continue  # the edge in the middle is soft
                    want = (x * 255 // width, (2 * y + firsts[-1]) * 255 // height, 40 if x < width // 2 else 200)
                    self.assertTrue(all(abs(a - b) < 9 for a, b in zip(got.getpixel((x, y)), want)), (x, y, got.getpixel((x, y)), want))
        self.assertIn(firsts, ([0, 1, 0], [1, 0, 1]))
        return s, f

    def test_the_screen(self):
        s, f = self.picture(640, 360, 3, b"PAD 10 00 00 80 80 80 80\nSLOTS\n")
        self.assertEqual(self.said(), "connected 5")  # buttons arrive in the middle of it
        s.sendall(b"SLOTS\n")
        self.assertTrue(f.readline().startswith(b"ERROR"))  # and what was asked in the middle is not answered late

    def test_every_point_comes_in_turn(self):
        self.every_point(3)

    def test_every_point_in_720p(self):
        self.every_point(2)

    def every_point(self, step):
        turns = 2 * step * step  # two halves of the lines each
        s, f = socket.create_connection(("127.0.0.1", self.port), timeout=5), None
        f = s.makefile("rb")
        f.readline()
        seen = []
        for _ in range(2 * turns):
            s.sendall(b"SCREEN\n")
            head = f.readline().split()
            seen.append(tuple(map(int, head[3:])))
            jpeg = b""
            while n := struct.unpack(">H", f.read(2))[0]:
                jpeg += f.read(n)
            # It has the points it says: on this screen all of these look the same, and no others do.
            (red, _), (green, _), _ = Image.open(io.BytesIO(jpeg)).convert("RGB").getextrema()
            right, down = seen[-1][2:]
            self.assertTrue(abs(red - 40 - right * 80) < 9 and abs(green - 40 - down * 80) < 9, (red, green, seen[-1]))
        self.assertEqual({p[1] for p in seen}, {step})
        for start in range(0, turns + 1):  # whenever somebody begins to look
            self.assertEqual(len(set(seen[start:start + turns])), turns)
        self.assertTrue(all(a[2:] == b[2:] for a, b in zip(seen, seen[1:]) if b[0] == 1))  # both halves have the same ones
        f.close()
        s.close()

    def test_the_screen_changes_places(self):
        self.picture(640, 360, 3)  # nothing of a place that is wiped by now

    def test_a_quick_press_is_seen(self):
        s, f = self.connect()
        s.sendall(b"PAD 10 00 00 80 80 80 80\nPAD 00 00 00 80 80 80 80\n")
        self.assertEqual(self.said(), "connected 5")
        self.assertEqual(self.said().split()[4], "10")
        start = time.monotonic()
        self.assertEqual(self.said().split()[4], "0")
        self.assertGreater(time.monotonic() - start, 0.01)  # (0.02 here, 0.05 on a PS3)
        f.close()
        s.close()

    def test_a_game_takes_the_screen(self):
        root = pathlib.Path(self.etc).parents[1]
        s, f = socket.create_connection(("127.0.0.1", self.port), timeout=5), None
        f = s.makefile("rb")
        f.readline()

        def ask():
            s.sendall(b"SCREEN\n")
            head = f.readline()
            if head != b"SCREEN 0 0 0 0 0 0\n":
                while n := struct.unpack(">H", f.read(2))[0]:
                    f.read(n)
            return int(head.split()[1])
        for _ in range(3):  # each time in the middle of a picture
            self.assertEqual(ask(), 640)
            s.sendall(b"SCREEN\n")
            # The game comes when the picture is on its way, not before: then there would be none.
            self.assertTrue(f.readline().startswith(b"SCREEN 640"))
            (root / "game_plugin").touch()
            time.sleep(0.05)
            (root / "taken").touch()
            while n := struct.unpack(">H", f.read(2))[0]:
                f.read(n)
            self.assertEqual([ask() for _ in range(5)], [0] * 5)
            s.sendall(b"PAD 10 00 00 80 80 80 80\nPAD 00 00 00 80 80 80 80\n")  # the buttons go on
            (root / "taken").unlink()
            self.assertEqual(ask(), 0)
            (root / "game_plugin").unlink()
            self.assertEqual([ask() for _ in range(3)], [0, 0, 640])  # not at once
        f.close()
        s.close()

    def test_a_small_screen(self):
        self.picture(720, 480, 1)

    def test_an_odd_screen(self):
        s, f = self.connect()
        s.sendall(b"SCREEN\nSCREEN\n")
        self.assertEqual([f.readline(), f.readline()], ["SCREEN 0 0 0 0 0 0\n"] * 2)
        f.close()
        s.close()

    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        subprocess.run([os.environ.get("CC", "cc"), "-g", "-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined", "-DBREAKING_WRITES", f"-I{HERE}/shim", f"-I{HERE}/../common",
                        str(HERE / "../play/source/main.c"), str(HERE / "play_host.c"), "-o", f"{t.name}/play", "-lpthread"], check=True)
        self.etc = pathlib.Path(t.name) / "dev_flash2/etc"
        self.etc.mkdir(parents=True)
        self.p = subprocess.Popen([f"{t.name}/play"], env={**os.environ, "FAKE_ROOT": t.name, "FAKE_SCREEN": self.SCREENS.get(self._testMethodName, "1920 1080 7680 65536"), **({"FAKE_POINTS": self.POINTS[self._testMethodName]} if self._testMethodName in self.POINTS else {}), **({"FAKE_SLOW_ACCEPT": "1"} if "hangs_up" in self._testMethodName else {}), **({"FAKE_FLIPS": "3001"} if "places" in self._testMethodName else {})}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.port = int(self.p.stdout.readline().split()[1])

        def stop():
            _, err = self.p.communicate(timeout=10)
            self.assertEqual(self.p.returncode, 0, err)
        self.addCleanup(stop)

    def connect(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        f = s.makefile("r")
        self.assertEqual(f.readline(), "PS3Upload play 0.0.20\n")
        return s, f

    def said(self):
        return self.p.stdout.readline().strip()

    def test_one_that_hangs_up_turns_nobody_away(self):
        for _ in range(3):
            cut_off(self.port)
            time.sleep(0.15)
            s, f = self.connect()
            f.close()
            s.close()

    def test_controller(self):
        s, f = self.connect()
        s.sendall(b"PAD 10 40 00 80 80 80 80\nPAD 00 00 01 0")
        time.sleep(0.05)
        s.sendall(b"0 ff 80 80\nPAD zz\nPAD 1\n")
        self.assertEqual(self.said(), "connected 5")
        #                                    d1 d2 rx ry lx ly  right left up down tri circ cross sq L1 R1 L2 R2 motion
        self.assertEqual(self.said(), "pad 3: 0 0 10 40 80 80 80 80 0 0 ff 0 0 0 ff 0 0 0 0 0 200 200 200 200")
        self.assertEqual(self.said(), "pad 3: 1 0 0 0 80 80 0 ff 0 0 0 0 0 0 0 0 0 0 0 0 200 200 200 200")
        f.close()
        s.close()
        # Nothing stays pressed, and the controller is gone.
        self.assertEqual(self.said(), "pad 3: 0 0 0 0 80 80 80 80 0 0 0 0 0 0 0 0 0 0 0 0 200 200 200 200")
        self.assertEqual(self.said(), "gone 3")

    def test_opens_and_closes_remote_play(self):
        s, f = self.connect()
        self.addCleanup(s.close)
        self.addCleanup(f.close)
        root = self.etc.parent.parent

        def ask(what):
            s.sendall(f"REMOTE {what}\n".encode())
            return f.readline().strip()
        self.assertEqual([ask(x) for x in ("ask", "close", "open", "ask", "open")], ["REMOTE closed", "REMOTE closed", "REMOTE open", "REMOTE open", "REMOTE open"])
        self.assertEqual([ask(x) for x in ("close", "ask")], ["REMOTE closed", "REMOTE closed"])
        # A game starts: the menu is left alone.
        (root / "game_plugin").touch()
        self.assertIn("not in its home menu", ask("open"))
        (root / "game_plugin").unlink()
        # The menu comes back a little later.
        (root / "taken").touch()
        threading.Timer(0.5, (root / "taken").unlink).start()
        self.assertEqual([ask(x) for x in ("open", "close")], ["REMOTE open", "REMOTE closed"])
        # Where Circle means "enter", Cross goes back.
        (root / "circle_enters").touch()
        (self.etc / "xRegistry.sys").write_bytes(settings([*ACCOUNTS, ("/setting/system/buttonAssign", 1, bytes(4))]))
        self.assertEqual([ask(x) for x in ("open", "close")], ["REMOTE open", "REMOTE closed"])
        (root / "circle_enters").unlink()
        (self.etc / "xRegistry.sys").write_bytes(settings([*ACCOUNTS, ("/setting/system/buttonAssign", 1, bytes([0, 0, 0, 1]))]))
        self.assertEqual([ask(x) for x in ("open", "close")], ["REMOTE open", "REMOTE closed"])
        (root / "no_premo").touch()
        self.assertIn("did not open", ask("open"))

    def asker(self):
        s, f = self.connect()
        self.addCleanup(s.close)
        self.addCleanup(f.close)
        self.file = self.etc / "xRegistry.sys"

        def ask(what):
            s.sendall(what.encode() + b"\n")
            lines = [f.readline().split()]
            while lines[-1][0] not in ("END", "ERROR", "DONE"):
                lines.append(f.readline().split())
            return lines
        return ask

    def test_paired_devices(self):
        ask = self.asker()
        self.assertEqual(ask("what"), [["ERROR", "what?"]])
        self.assertEqual(ask("PAIRED")[0][0], "ERROR")  # no such file
        known = [MAC.hex(), ID.hex(), KEY.hex()]
        for before in ([], ACCOUNTS):
            self.file.write_bytes(settings([*before, *device(1), *nobody(2), *device(8, 3)]))
            self.assertEqual(ask("PAIRED"), [["DEVICE", "1", "0", *known], ["DEVICE", "8", "3", *known], ["END"]])
        self.file.write_bytes(settings(ACCOUNTS))
        self.assertEqual(ask("PAIRED"), [["END"]])

    def test_pair_and_back(self):
        ask = self.asker()
        self.root = self.etc.parent.parent
        copies = self.root / "dev_hdd0/tmp/ps3upload"
        copies.mkdir(parents=True)
        # Slot 2: no values yet; 3: another length; 4: free.
        odd = [(n, k, v and v[:5]) for n, k, v in nobody(3)]
        before = settings([*ACCOUNTS, *device(1), *[(n, k, None) for n, k, _ in device(2)], *odd, *nobody(4), *nobody(5), ("/setting/z", 2, b"last")])
        self.file.write_bytes(before)
        slots = [x[2] for x in ask("SLOTS")[:-1]]
        self.assertEqual(slots, ["used", "missing", "missing", "free", "free", "missing", "missing", "missing"])
        mac, id, key = b"\2" + os.urandom(5), os.urandom(16), os.urandom(16)
        order = f"PAIR {mac.hex()} {id.hex()} {key.hex()}"
        for bad in ("PAIR ", order[:-1], order + "0", order + " 1", f"PAIR {mac.hex()} {bytes(16).hex()} {key.hex()}", f"UNPAIR 1 {id.hex()}", f"UNPAIR 4 {id.hex()}", "UNPAIR 9", f"UNPAIR 4 {bytes(16).hex()}"):
            self.assertEqual(ask(bad)[0][0], "ERROR", bad)
        self.assertEqual((self.file.read_bytes(), list(copies.iterdir())), (before, []))
        self.assertEqual(ask(order), [["DONE", "4", "/dev_hdd0/tmp/ps3upload/xRegistry.1.sys"]])
        self.assertEqual((copies / "xRegistry.1.sys").read_bytes(), before)
        after = self.file.read_bytes()
        self.assertEqual(after, settings([*ACCOUNTS, *device(1), *[(n, k, None) for n, k, _ in device(2)], *odd, *device(4, 0, mac, id, key, OURS), *nobody(5), ("/setting/z", 2, b"last")]))
        self.assertIn(["DEVICE", "4", "0", mac.hex(), id.hex(), key.hex()], ask("PAIRED"))
        self.assertEqual(ask(f"UNPAIR 4 {id.hex()}"), [["DONE", "4", "/dev_hdd0/tmp/ps3upload/xRegistry.2.sys"]])
        self.assertEqual(self.file.read_bytes(), before)
        # No place for a copy, or no way to write: it stays as it was.
        self.file.chmod(0o400)
        self.assertIn("before", ask(order)[0])
        self.file.chmod(0o600)
        for f in copies.iterdir():
            f.unlink()
        copies.rmdir()
        self.assertIn("copy", ask(order)[0])
        self.assertEqual(self.file.read_bytes(), before)

    def test_pair_grows_an_empty_place(self):
        ask = self.asker()
        copies = self.etc.parent.parent / "dev_hdd0/tmp/ps3upload"
        copies.mkdir(parents=True)
        before = settings([*ACCOUNTS[:20], *empty(1), ("/setting/z", 2, b"last")])
        self.file.write_bytes(before)
        self.assertEqual(ask("SLOTS")[:-1], [["SLOT", "1", "free"], *[["SLOT", str(i), "missing"] for i in range(2, 9)]])
        mac, id, key = b"\2" + os.urandom(5), os.urandom(16), os.urandom(16)
        self.assertEqual(ask(f"PAIR {mac.hex()} {id.hex()} {key.hex()}")[0][0], "DONE")
        self.assertEqual(self.file.read_bytes(), settings([*ACCOUNTS[:20], *device(1, 0, mac, id, key, OURS), ("/setting/z", 2, b"last")]))
        self.assertEqual(ask("PAIRED")[:-1], [["DEVICE", "1", "0", mac.hex(), id.hex(), key.hex()]])
        self.assertEqual(ask(f"UNPAIR 1 {id.hex()}")[0][0], "DONE")
        self.assertEqual(ask("SLOTS")[:-1], [["SLOT", "1", "free"], *[["SLOT", str(i), "missing"] for i in range(2, 9)]])
        self.assertEqual(self.file.read_bytes(), settings([*ACCOUNTS[:20], *nobody(1), ("/setting/z", 2, b"last")]))

    def test_a_write_that_breaks_off_is_undone(self):
        ask = self.asker()
        copies = self.etc.parent.parent / "dev_hdd0/tmp/ps3upload"
        copies.mkdir(parents=True)
        before = settings([*ACCOUNTS[:300], *empty(1), *empty(2), *ACCOUNTS[300:], ("/setting/z", 2, b"last")])
        fails, order = self.etc / "xRegistry.sys.fails", f"PAIR {MAC.hex()} {ID.hex()} {KEY.hex()}"
        broke = 0
        for n in range(1, 60):
            self.file.write_bytes(before)
            for f in copies.iterdir():
                f.unlink()
            fails.write_text(str(n))
            said = ask(order)[0]
            if fails.exists():  # there are no more writes than that
                fails.unlink()
                self.assertEqual(said[0], "DONE")
                break
            self.assertIn("before", said, n)
            self.assertEqual(self.file.read_bytes(), before, n)
            broke += 1
        self.assertGreaterEqual(broke, 5)

    def test_names_and_room(self):
        ask = self.asker()
        (self.etc.parent.parent / "dev_hdd0/tmp/ps3upload").mkdir(parents=True)
        order = f"PAIR {MAC.hex()} {ID.hex()} {KEY.hex()}"
        # An old name that is longer than ours: nothing after it moves.
        self.file.write_bytes(settings([*nobody(1, b"somebody's old phone\0"), ("/setting/z", 2, b"last")]))
        self.assertEqual(ask(order)[0][0], "DONE")
        self.assertEqual(self.file.read_bytes(), settings([*device(1, name=OURS.ljust(21, b"\0")), ("/setting/z", 2, b"last")]))
        # The values must stay in their part of the file, also where the file goes on: ours needs 48 bytes more.
        def full(left):
            used = len(settings(empty(1)).rstrip(b"\0")) + 10
            names = [(f"/setting/full/{i}", 2, b"x" * 60000 if i == 0 else b"") for i in range(2)]
            more = 0x20000 - left - used - 60000 - 10
            names[1] = (names[1][0], 2, b"y" * more)
            made = settings([*empty(1), *names])
            self.assertEqual(len(made.rstrip(b"\0")), 0x20000 - left)
            return made.ljust(0x40000, b"\0")
        self.file.write_bytes(full(47))
        self.assertIn("before", ask(order)[0])
        self.assertEqual(self.file.read_bytes(), full(47))
        self.file.write_bytes(full(48))
        self.assertEqual(ask(order)[0][0], "DONE")

    def test_the_ps3_writes_its_settings_meanwhile(self):
        ask = self.asker()
        (self.etc.parent.parent / "dev_hdd0/tmp/ps3upload").mkdir(parents=True)
        self.file.write_bytes(settings([*ACCOUNTS[:9], *nobody(1)]))
        # One more entry before ours: every place moves.
        moved = settings([*ACCOUNTS[:10], *nobody(1)])
        meanwhile = self.etc / "xRegistry.sys.meanwhile"
        meanwhile.write_bytes(moved)
        order = f"PAIR {MAC.hex()} {ID.hex()} {KEY.hex()}"
        self.assertEqual(ask(order)[0][0], "DONE")
        self.assertFalse(meanwhile.exists())
        self.assertEqual(self.file.read_bytes(), settings([*ACCOUNTS[:10], *device(1, name=OURS)]))
        # The place is taken by somebody else in that moment.
        for f in (self.etc.parent.parent / "dev_hdd0/tmp/ps3upload").iterdir():
            f.unlink()
        self.file.write_bytes(settings(nobody(1)))
        taken = settings(device(1, id=KEY))
        meanwhile.write_bytes(taken)
        self.assertIn("meanwhile;", ask(order)[0])
        self.assertEqual(self.file.read_bytes(), taken)

    def test_a_copy_that_is_old_already(self):
        """The PS3 writes a setting right after the copy: undoing with that copy would take the setting away."""
        ask = self.asker()
        copies = self.etc.parent.parent / "dev_hdd0/tmp/ps3upload"
        copies.mkdir(parents=True)
        order = f"PAIR {MAC.hex()} {ID.hex()} {KEY.hex()}"
        before = settings([*ACCOUNTS[:9], *nobody(1), ("/setting/z", 2, b"last")])
        after = settings([*ACCOUNTS[:9], *nobody(1), ("/setting/z", 2, b"LAST")])
        self.file.write_bytes(before)
        late = self.etc / "xRegistry.sys.late"
        late.write_bytes(after)
        self.assertIn("meanwhile;", ask(order)[0])
        self.assertFalse(late.exists())
        self.assertEqual((self.file.read_bytes(), (copies / "xRegistry.1.sys").read_bytes()), (after, before))
        self.assertEqual(ask(order)[0][0], "DONE")  # the next try

    def test_a_file_out_of_order_is_left_alone(self):
        ask = self.asker()
        (self.etc.parent.parent / "dev_hdd0/tmp/ps3upload").mkdir(parents=True)
        good = settings([*ACCOUNTS[:9], *nobody(1)])
        twice = settings([*nobody(1), *nobody(1)])
        end = good.rindex(b"\xaa\xbb\xcc\xdd\xee")
        order = f"PAIR {MAC.hex()} {ID.hex()} {KEY.hex()}"
        for bad in (b"", good[:0x11], good[:0xFFF1], good[:end], good[:0xFFF0] + b"\0\0" + good[0xFFF2:], good[:0x12] + b"\xff" + good[0x13:], good[:0xFFF8] + b"\7" + good[0xFFF9:], twice, os.urandom(0x20000)):
            self.file.write_bytes(bad)
            for what in ("SLOTS", "PAIRED", order, f"UNPAIR 1 {ID.hex()}"):
                self.assertEqual(ask(what)[0][0], "ERROR")
            self.assertEqual(self.file.read_bytes(), bad)
        self.file.write_bytes(good[:end + 5])  # it may end right there
        self.assertEqual(ask("SLOTS")[0], ["SLOT", "1", "free"])

    def test_rubbish(self):
        s, f = self.connect()
        s.sendall(b"\0" * 2000 + b"x" * 3000)
        f.close()
        s.close()
        self.connect()


def compile_host(name, to):
    subprocess.run([os.environ.get("CC", "cc"), "-g", f"-I{HERE}/shim", f"-I{HERE}/../common", str(HERE / f"../{name}/source/main.c"), str(HERE / f"{name}_host.c"),
                    "-o", str(to), "-lpthread"], check=True)


class Page:
    """As much of a WebSocket as the app's page uses."""

    def __init__(self, port, path):
        self.s = socket.create_connection(("127.0.0.1", port), timeout=20)
        self.s.sendall(f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
                       f"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {base64.b64encode(bytes(16)).decode()}\r\n\r\n".encode())
        self.f = self.s.makefile("rb")
        self.code = int(self.f.readline().split()[1])
        while self.f.readline().strip():
            pass

    def send(self, data):
        """Text or bytes."""
        kind, data = (0x81, data.encode()) if isinstance(data, str) else (0x82, data)
        self.s.sendall(bytes([kind, 0x80 | len(data)]) + bytes(4) + data)

    def next(self):
        head = self.f.read(2)
        n = head[1]
        if n == 126:
            n = struct.unpack(">H", self.f.read(2))[0]
        elif n == 127:
            n = struct.unpack(">Q", self.f.read(8))[0]
        data = self.f.read(n)
        return json.loads(data) if head[0] & 15 == 1 else data

    def close(self):
        self.f.close()
        self.s.close()


class Whole(unittest.TestCase):
    """The page's side of the engine, our real helper, the real plugin."""

    def setUp(self):
        engine, plugin = HERE / "../../engine/target/debug/ps3upload-engine", HERE / "../dist/play.sprx"
        if not engine.exists() or not plugin.exists():
            self.skipTest("make -C ps3 and cargo build in engine/ first")
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = pathlib.Path(t.name)
        for d in ("ps3/dev_hdd0", "ps3/dev_flash2/etc"):
            (self.root / d).mkdir(parents=True)
        for name in ("helper", "play"):
            compile_host(name, self.root / name)
        # Five ports in a row: helper, (loader's name), plugin, Remote Play, engine. Far from those that
        # computers give out by themselves, and random: tests run side by side.
        # Nothing here speaks UDP on the first port: holding that keeps the other tests away from all five.
        while True:
            self.helper = random.randrange(20000, 32000, 8)
            mine = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                mine.bind(("127.0.0.1", self.helper))
                for n in range(5):
                    socket.create_server(("127.0.0.1", self.helper + n)).close()
                break
            except OSError:
                mine.close()
        self.addCleanup(mine.close)
        self.port = self.helper + 4
        self.lines = []
        helper = self.run_here("helper", {"FAKE_PS3": str(self.root / "ps3"), "FAKE_PORT": str(self.helper)})
        self.assertEqual(helper.stdout.readline(), f"port {self.helper}\n")

        def watch():
            for line in helper.stderr:
                self.lines.append(line.split())
                if line.startswith("LOAD "):  # the PS3 starts the plugin
                    self.play = self.run_here("play", {"FAKE_ROOT": str(self.root / "ps3"), "FAKE_PORT": str(self.helper + 2), "FAKE_SCREEN": "1280 720 5120 4096"})
        threading.Thread(target=watch, daemon=True).start()
        self.engine = None
        self.addCleanup(lambda: (self.engine.kill(), self.engine.wait()))
        self.start_engine()

    def start_engine(self):
        """Again: the one that runs is killed, as a phone does it."""
        if self.engine:
            self.engine.kill()
            self.engine.wait()
        engine = HERE / "../../engine/target/debug/ps3upload-engine"
        self.engine = subprocess.Popen([engine], env={**os.environ, "PS3UPLOAD_PORT": str(self.port), "PS3UPLOAD_STATE_DIR": str(self.root / "state")}, stdout=subprocess.DEVNULL)
        for _ in range(200):
            try:
                self.id = self.ask("/consoles", {"host": "127.0.0.1", "helper_port": self.helper})["id"]
                break
            except OSError:
                time.sleep(0.05)

    def run_here(self, name, env):
        p = subprocess.Popen([str(self.root / name)], env={**os.environ, **env}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def stop():
            p.kill()
            p.wait()
            for f in (p.stdin, p.stdout, p.stderr):
                f.close()
        self.addCleanup(stop)
        return p

    def ask(self, path, body):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}/api{path}", data=json.dumps(body).encode(), headers={"content-type": "application/json"})
        with urllib.request.urlopen(r, timeout=30) as a:
            return json.load(a)

    def page(self, picture, menu=False):
        p = Page(self.port, f"/api/consoles/{self.id}/play?picture={'true' if picture else 'false'}&menu={'true' if menu else 'false'}")
        self.assertEqual(p.code, 101)
        self.addCleanup(p.close)
        return p

    def pad(self):
        """The next buttons the PS3 gets: the two bytes."""
        while True:
            line = self.play.stdout.readline().split()
            if line[0] == "pad":
                return line[4], line[5]

    def test_controller(self):
        page = self.page(True)
        ready = page.next()
        self.assertEqual((ready["type"], ready["picture"]), ("ready", False))
        self.assertIn("settings file", ready["why"])
        self.assertEqual(self.pad(), ("0", "0"))
        page.send(bytes([0x10, 0x40, 0, 128, 128, 128, 128]))
        self.assertEqual(self.pad(), ("10", "40"))
        other = self.page(False)
        self.assertIn("Another computer", other.next()["text"])
        page.close()
        self.assertEqual(self.pad(), ("0", "0"))
        # The plugin runs already: the next one needs no second start.
        again = self.page(False)
        self.assertEqual(again.next(), {"type": "ready", "picture": False, "why": None})
        self.assertEqual([x[0] for x in self.lines if x], ["LOAD"])
        self.assertEqual((self.root / "ps3/dev_hdd0/tmp/ps3upload/play.sprx").read_bytes(), (HERE / "../dist/play.sprx").read_bytes())

    def test_the_menu(self):
        page = self.page(False, True)
        self.assertEqual(page.next(), {"type": "ready", "picture": True, "why": None})
        start = time.monotonic()
        for i in range(20):
            got = page.next()
            self.assertEqual((got[0], struct.unpack(">HH", got[1:5]), got[6], got[9:11], got[-2:]), (4, (640, 360), 2, b"\xff\xd8", b"\xff\xd9"))
            self.assertEqual(got[5], (first := got[5] if i == 0 else 1 - first))
            if i == 5:  # the buttons go through while it runs
                page.send(bytes([0x10, 0x40, 0, 128, 128, 128, 128]))
        self.assertGreater(time.monotonic() - start, 19 * 0.03)  # no more than it may ask for
        while self.pad() != ("10", "40"):
            pass
        page.close()
        while self.pad() != ("0", "0"):  # nothing stays pressed
            pass
        self.assertRegex((self.root / "state/engine.log").read_text(), r"The menu: 640x360, [23]\d\.\d pictures a second")
        self.assertEqual(self.page(False).next(), {"type": "ready", "picture": False, "why": None})

    def test_pairing_script(self):
        etc, copies = self.root / "ps3/dev_flash2/etc/xRegistry.sys", self.root / "ps3/dev_hdd0/tmp/ps3upload"

        def script(*words):
            r = subprocess.run([sys.executable, str(HERE / "../../scripts/pair_ps3.py"), "127.0.0.1", "--port", str(self.helper), *words], capture_output=True, text=True, timeout=30)
            return r.returncode, r.stdout + r.stderr
        self.assertIn("Open the Play page once", script()[1])
        before = settings([*ACCOUNTS, *nobody(1), *nobody(2)])
        etc.write_bytes(before)
        page = self.page(False)
        self.assertEqual(page.next()["type"], "ready")
        self.pad()
        page.close()
        time.sleep(0.5)
        code, said = script()
        self.assertEqual((code, etc.read_bytes()), (0, before), said)
        self.assertIn("SLOT 2 free", said)
        code, said = script("--pair")
        self.assertEqual(code, 0, said)
        self.assertIn("DONE 1 /dev_hdd0/tmp/ps3upload/xRegistry.1.sys", said)
        self.assertIn("Restarting the PS3: 221", said)
        self.assertEqual((copies / "xRegistry.1.sys").read_bytes(), before)
        after = etc.read_bytes()
        self.assertEqual((len(after), 30 < sum(a != b for a, b in zip(before, after)) <= 47), (len(before), True))
        # The Play page finds the device by itself.
        page = self.page(True)
        self.assertIn("Start it there", page.next()["why"])
        page.close()
        time.sleep(0.5)
        code, said = script("--unpair", "2")
        self.assertIn("Nothing was changed", said)
        code, said = script("--unpair", "1")
        self.assertEqual((code, etc.read_bytes()), (0, before), said)

    def test_pairing_api(self):
        etc, copies = self.root / "ps3/dev_flash2/etc/xRegistry.sys", self.root / "ps3/dev_hdd0/tmp/ps3upload"
        before = settings([*ACCOUNTS, *nobody(1), *nobody(2)])
        etc.write_bytes(before)

        def call(method, path, body=None):
            request = urllib.request.Request(
                f"http://127.0.0.1:{self.port}/api/consoles/{self.id}{path}",
                method=method,
                data=None if body is None else json.dumps(body).encode(),
                headers={"content-type": "application/json"},
            )
            try:
                with urllib.request.urlopen(request, timeout=30) as answer:
                    return answer.status, json.load(answer)
            except urllib.error.HTTPError as error:
                code, said = error.code, json.load(error)
                error.close()
                return code, said

        code, found = call("GET", "/remote-play/pairing")
        self.assertEqual(code, 200, found)
        self.assertEqual((found["paired"], found["free"], found["missing"]), (0, 2, 6))
        self.assertEqual([x["state"] for x in found["slots"]], ["free", "free", "missing", "missing", "missing", "missing", "missing", "missing"])
        self.assertNotIn(MAC.hex(), json.dumps(found))

        code, _ = call("POST", "/remote-play/pair", {"confirm": False})
        self.assertEqual((code, etc.read_bytes()), (400, before))

        code, result = call("POST", "/remote-play/pair", {"confirm": True})
        self.assertEqual(code, 200, result)
        self.assertEqual((result["paired"], result["restarted"], result["pairing"]["paired"], result["pairing"]["free"]), (True, True, 1, 1))
        self.assertNotIn(ID.hex(), json.dumps(result))
        self.assertNotIn(KEY.hex(), json.dumps(result))
        self.assertEqual((copies / "xRegistry.1.sys").read_bytes(), before)
        after = etc.read_bytes()
        self.assertEqual((len(after), 30 < sum(a != b for a, b in zip(before, after)) <= 47), (len(before), True))
        code, found = call("GET", "/remote-play/pairing")
        self.assertEqual((code, found["paired"], found["free"], found["missing"]), (200, 1, 1, 6))

    def test_picture(self):
        (self.root / "ps3/dev_flash2/etc/xRegistry.sys").write_bytes(settings(device(1)))
        page = self.page(True)
        ready = page.next()
        self.assertIs(ready.get("picture"), False, ready)
        self.assertIn("Start it there", ready["why"])
        page.close()
        time.sleep(0.3)

        got, asked = [], []

        def packet(kind, data):
            p = bytes([0x80, kind, 0, 1, 0, 0, 0, 9]).ljust(16, b"\0") + struct.pack(">H", len(data)).ljust(16, b"\0") + data
            return b"%x\r\n" % len(p) + p + b"\r\n"

        def serve(s):
            with s, s.makefile("rb") as f:
                head = [f.readline().decode().strip()]
                while head[-1]:
                    head.append(f.readline().decode().strip())
                what = head[0].split()[1].removeprefix("/sce/premo/session")
                asked.append(what)
                if what == "/pad":
                    while data := f.read(128):
                        got.append((data[5], data[7]))
                    return
                s.sendall(b"HTTP/1.1 200 OK\r\nSessionID: 12\r\nPREMO-Nonce: " + base64.b64encode(bytes(16)) + b"\r\n\r\n")
                if what == "/video":
                    s.sendall(packet(0xFF, b"\0\0\0\1\x67abc") + packet(0xFF, b"\0\0\0\1\x41def") + packet(0xFD, b""))
                    f.read()
                if what == "/audio":
                    f.read()
        server = socket.create_server(("127.0.0.1", self.helper + 3))
        self.addCleanup(server.close)

        def accept():
            while True:
                try:
                    s = server.accept()[0]
                except OSError:
                    return
                threading.Thread(target=serve, args=(s,), daemon=True).start()
        threading.Thread(target=accept, daemon=True).start()

        page = self.page(True)
        self.assertEqual(page.next(), {"type": "ready", "picture": True, "why": None})
        self.assertEqual(page.next(), b"\2\0\0\0\x09\0\0\0\1\x67abc")
        self.assertEqual(page.next(), b"\1\0\0\0\x09\0\0\0\1\x41def")
        self.assertEqual(page.next(), {"type": "reset"})
        page.send(bytes([0x08, 0, 0, 128, 128, 128, 128]))
        end = time.monotonic() + 5
        while (8, 0) not in got and time.monotonic() < end:
            time.sleep(0.02)
        self.assertIn((8, 0), got)
        page.close()
        while "/ctrl" not in asked and time.monotonic() < end:
            time.sleep(0.02)
        self.assertEqual(sorted(asked), ["", "/audio", "/ctrl", "/pad", "/video"])


if __name__ == "__main__":
    unittest.main()
