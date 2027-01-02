#!/usr/bin/env python3
"""The helper's source on this computer: python3 ps3/test/test_helper.py (needs only a C compiler).

With engine/ built (cargo build) it also runs PS3Upload's own engine against it."""
import ftplib
import os
import pathlib
import hashlib
import json
import http.server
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
import urllib.parse
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import pretend_disc  # noqa: E402
VERSION = "0.0.17"


def package(content_id, kind, files):
    """A debug package, written here on its own from the format's description. files: name -> bytes, or None for a folder."""
    def crypt(seed, data):
        out = bytearray(data)
        for n in range(0, len(data), 16):
            k = hashlib.sha1(seed[:8] * 2 + seed[8:] * 2 + bytes(24) + struct.pack(">Q", n // 16)).digest()
            for i in range(n, min(n + 16, len(data))):
                out[i] ^= k[i - n]
        return bytes(out)
    table, names, bodies = [], b"", b""
    base = len(files) * 32
    spaced = [n.encode() for n in files]
    names_size = sum(-(-len(n) // 16) * 16 for n in spaced)
    for n, body in zip(spaced, files.values()):
        table.append(struct.pack(">IIQQII", base + len(names), len(n), base + names_size + len(bodies), len(body or b""), 0x80000004 if body is None else 0x80000003, 0))
        names += n.ljust(-(-len(n) // 16) * 16, b"\0")
        bodies += (body or b"").ljust(-(-len(body or b"") // 16) * 16, b"\0")
    data = b"".join(table) + names + bodies
    seed = hashlib.md5(data).digest()
    head = b"\x7fPKG" + struct.pack(">HHIIIIQQQ", 0, 1, 0xC0, 1, 0x80, len(files), 0x140 + len(data), 0x140, len(data)) + content_id.encode().ljust(0x30, b"\0") + seed + bytes(16)
    return (head + bytes(0x40) + struct.pack(">III", 2, 4, kind)).ljust(0x140, b"\0") + crypt(seed, data)


def sfo(title):
    v = title.encode() + b"\0"
    return b"\0PSF\1\1\0\0" + struct.pack("<III", 36, 44, 1) + struct.pack("<HHIII", 0, 0x0204, len(v), 128, 0) + b"TITLE\0\0\0" + v


def cut_off(port):
    """Connects and cuts it off at once, like a port check: the PS3's accept then fails."""
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    s.close()


class Helper(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        cls.exe = f"{cls.dir.name}/helper"
        subprocess.run([os.environ.get("CC", "cc"), "-g", "-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined", f"-I{HERE}/shim",
                        f"-I{HERE}/../common", str(HERE / "../helper/source/main.c"), str(HERE / "helper_host.c"), "-o", cls.exe, "-lpthread"], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.dir.cleanup()

    ENV = {
        "test_one_that_hangs_up_turns_nobody_away": {"FAKE_SLOW_ACCEPT": "1"},
        "test_a_newer_loader_takes_its_place": {"FAKE_LOADER": "1"},
        "test_a_menu_that_takes_its_time": {"FAKE_SLOW_MENU": "1"},
        "test_a_ps3_that_does_not_give_its_fan": {"FAKE_OLD_COBRA": "1"},
        "test_the_clock_is_set": {"FAKE_CLOCK": "-3654", "FAKE_ZONE": "60 60"},
        "test_a_zone_that_is_not_told": {"FAKE_ZONE": "none"},
    }

    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = pathlib.Path(t.name)
        for d in ("dev_hdd0/game", "dev_hdd0/tmp", "dev_hdd0/packages", "dev_hdd0/mms/db", "dev_hdd0/vsh", "dev_hdd0/home/00000001/savedata/S", "dev_usb000", "dev_flash/vsh"):
            (self.root / d).mkdir(parents=True)
        self.start(**self.ENV.get(self._testMethodName, {}))

        def stop():
            self.p.stdin.close()
            code = self.p.wait(15)
            self.reader.join()
            self.p.stdout.close()
            self.p.stderr.close()
            self.assertEqual(code, 0, "".join(self.err))
        self.addCleanup(stop)

    def start(self, **env):
        self.p = subprocess.Popen([self.exe], env={**os.environ, "FAKE_PS3": str(self.root), **env}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.port = int(self.p.stdout.readline().split()[1])
        self.err = []
        self.reader = threading.Thread(target=self.listen, args=(self.p.stderr, self.err))
        self.reader.start()

    @staticmethod
    def listen(pipe, to):
        to.extend(pipe)

    def ftp(self):
        f = ftplib.FTP()
        f.connect("127.0.0.1", self.port, timeout=10)
        f.login("a", "b")
        self.addCleanup(f.close)
        return f

    def put(self, f, name, data, rest=None):
        s = f.ntransfercmd(f"STOR {name}", rest)[0]
        s.sendall(data)
        s.close()
        return f.voidresp()

    def get(self, f, name, rest=None):
        out = []
        f.retrbinary(f"RETR {name}", out.append, rest=rest)
        return b"".join(out)

    def test_files(self):
        f = self.ftp()
        data = os.urandom(900001)
        self.put(f, "/dev_hdd0/packages/a b.pkg", data)
        self.assertEqual((self.root / "dev_hdd0/packages/a b.pkg").read_bytes(), data)
        self.assertEqual(self.get(f, "/dev_hdd0/packages/a b.pkg", 500000), data[500000:])
        self.put(f, "/dev_hdd0/packages/a b.pkg", b"tail", 100)  # exactly there, and nothing after it
        self.assertEqual((self.root / "dev_hdd0/packages/a b.pkg").read_bytes(), data[:100] + b"tail")
        with self.assertRaises(ftplib.error_perm):
            self.put(f, "/dev_hdd0/packages/a b.pkg", b"x", 105)
        self.put(f, "/dev_usb000/empty", b"")
        f.cwd("/dev_hdd0")
        f.cwd("packages")
        lines = []
        f.retrlines("MLSD", lines.append)
        self.assertEqual(len(lines), 1)
        self.assertRegex(lines[0], r"^type=file;size=104;modify=20\d{12}; a b\.pkg$")
        f.cwd("/")
        f.retrlines("MLSD", lines.append)
        self.assertTrue(any(x.startswith("type=dir;sizd=120000000000;") and x.endswith("; dev_hdd0") for x in lines))
        f.rename("/dev_hdd0/packages/a b.pkg", "/dev_hdd0/packages/c")
        self.put(f, "/dev_hdd0/packages/d", b"d")
        with self.assertRaises(ftplib.error_perm):
            f.rename("/dev_hdd0/packages/c", "/dev_hdd0/packages/d")  # never over another file
        f.delete("/dev_hdd0/packages/c")
        with self.assertRaises(ftplib.error_perm):
            f.size("/dev_hdd0/packages/c")

    def test_sums(self):
        """XXH64 as its author publishes it, for every length around its blocks, then in files."""
        def xxh64(data):  # written here from the description, slow and plain
            p = [0x9E3779B185EBCA87, 0xC2B2AE3D27D4EB4F, 0x165667B19E3779F9, 0x85EBCA77C2B2AE63, 0x27D4EB2F165667C5]
            m = (1 << 64) - 1
            turn = lambda v, n: (v << n | v >> (64 - n)) & m
            step = lambda a, x: turn((a + x * p[1]) & m, 31) * p[0] & m
            at = 0
            h = p[4]
            if len(data) >= 32:
                v = [(p[0] + p[1]) & m, p[1], 0, -p[0] & m]
                while at + 32 <= len(data):
                    v = [step(a, x) for a, x in zip(v, struct.unpack_from("<4Q", data, at))]
                    at += 32
                h = sum(turn(a, n) for a, n in zip(v, (1, 7, 12, 18))) & m
                for a in v:
                    h = ((h ^ step(0, a)) * p[0] + p[3]) & m
            h = (h + len(data)) & m
            while at + 8 <= len(data):
                h = (turn(h ^ step(0, struct.unpack_from("<Q", data, at)[0]), 27) * p[0] + p[3]) & m
                at += 8
            if at + 4 <= len(data):
                h = (turn(h ^ struct.unpack_from("<I", data, at)[0] * p[0] & m, 23) * p[1] + p[2]) & m
                at += 4
            for b in data[at:]:
                h = turn(h ^ b * p[4] & m, 11) * p[0] & m
            h = (h ^ h >> 33) * p[1] & m
            h = (h ^ h >> 29) * p[2] & m
            return f"{h ^ h >> 32:016x}"
        self.assertEqual((xxh64(b""), xxh64(b"abc")), ("ef46db3751d8e999", "44bc2cf5ad770999"))  # published
        f = self.ftp()
        data = os.urandom(700001)
        for n in [*range(70), 700001]:
            self.assertEqual(self.put(f, "/dev_hdd0/packages/x", data[:n]), f"226 OK sum={xxh64(data[:n])}")
        for at, n in ((0, 700001), (1, 262144), (262143, 5), (700001, 0), (123, 0)):
            self.assertEqual(f.sendcmd(f"XSUM {at} {n} /dev_hdd0/packages/x"), f"200 {xxh64(data[at:at + n])}")
        for bad in ("XSUM 1 700001 /dev_hdd0/packages/x", "XSUM 0 1 /dev_hdd0/packages", "XSUM 0 1", "XSUM", "XSUM 0 1 /dev_hdd0/../x"):
            with self.assertRaises(ftplib.error_perm, msg=bad):
                f.sendcmd(bad)

        # From the PS3 to the PS3, in pieces.
        self.assertEqual(f.sendcmd("XFROM /dev_hdd0/packages/x"), "200 700001")
        self.assertEqual(f.sendcmd("XCOPY 0 300000 /dev_usb000/a copy"), f"200 300000 sum={xxh64(data[:300000])}")
        self.assertEqual(f.sendcmd("XCOPY 250000 900000 /dev_usb000/a copy"), f"200 450001 sum={xxh64(data[250000:])}")
        self.assertEqual((self.root / "dev_usb000/a copy").read_bytes(), data)
        self.assertEqual(f.sendcmd("XCOPY 700001 10 /dev_usb000/a copy"), "200 0 sum=ef46db3751d8e999")
        for bad in ("XCOPY 700002 1 /dev_usb000/a copy", "XCOPY 0 1 /dev_flash/vsh/x", "XCOPY 0 1 /dev_hdd0/packages/X", "XCOPY 0 1 /dev_hdd0/packages"):
            with self.assertRaises(ftplib.error_perm, msg=bad):
                f.sendcmd(bad)
        self.assertEqual((self.root / "dev_hdd0/packages/x").read_bytes(), data)
        with self.assertRaises(ftplib.error_perm):
            f.sendcmd("XFROM /dev_hdd0/packages")
        with self.assertRaises(ftplib.error_perm):
            f.sendcmd("XCOPY 0 1 /dev_usb000/b")  # of nothing

    def test_sizes(self):
        f = self.ftp()
        game = self.root / "dev_hdd0/game/G"
        total = 0
        for i in range(60):
            d = game.joinpath(*(["d"] * (i % 7)), str(i))
            d.mkdir(parents=True)
            (d / "f").write_bytes(b"x" * i * 1000)
            total += i * 1000
        self.assertEqual(f.sendcmd("XSIZE /dev_hdd0/game/G"), f"200 {total} 60 66 whole")
        game.joinpath(*(["d"] * 40)).mkdir(parents=True)
        self.assertTrue(f.sendcmd("XSIZE /dev_hdd0/game/G").endswith(" part"))
        self.assertEqual(f.sendcmd("XSIZE /dev_hdd0/packages"), "200 0 0 0 whole")
        for bad in ("/", "/dev_hdd0/none"):
            with self.assertRaises(ftplib.error_perm):
                f.sendcmd(f"XSIZE {bad}")
        self.assertEqual(f.sendcmd("NOOP"), "200 OK")

    def test_large_list_and_tree(self):
        f = self.ftp()
        d = self.root / "dev_hdd0/game/TEST00001/USRDIR"
        d.mkdir(parents=True)
        for i in range(4000):
            (d / f"a file with quite a long name so that it fills the block {i:05}").touch()
        (d / "x/y/z").mkdir(parents=True)
        (d / "x/y/z/f").touch()
        lines = []
        f.cwd("/dev_hdd0/game/TEST00001/USRDIR")
        f.retrlines("MLSD", lines.append)
        self.assertEqual(len(set(lines)), 4001)
        f.rmd("/dev_hdd0/game/TEST00001")
        self.assertFalse((self.root / "dev_hdd0/game/TEST00001").exists())
        self.assertTrue((self.root / "dev_hdd0/game").is_dir())

    def test_what_the_ps3_needs_stays(self):
        f = self.ftp()
        for command in ("MKD /dev_flash/x", "DELE /dev_hdd0/mms/db/x", "RMD /dev_hdd0", "RMD /dev_hdd0/", "RMD /", "RMD /dev_hdd0/game", "RMD /dev_hdd0/home/00000001",
                        "RMD /dev_hdd0/home/00000001/savedata", "RMD /dev_hdd0/packages/../game", "RNFR /dev_hdd0/game", "MKD /dev_usb000", "RMD /dev_usb000", "MKD /dev_hdd0", "MKD /x/y", "DELE /dev_hdd0/boot_plugins_kernel.txt", "MKD /dev_usb000/boot_plugins_kernel.txt"):
            with self.assertRaises(ftplib.error_perm, msg=command):
                f.sendcmd(command)
        with self.assertRaises(ftplib.error_perm):
            self.put(f, "/dev_flash/vsh/x", b"x")
        f.rmd("/dev_hdd0/home/00000001/savedata/S")
        self.assertTrue((self.root / "dev_hdd0/home/00000001/savedata").is_dir())

    def test_a_break_keeps_what_arrived(self):
        f = self.ftp()
        s = f.ntransfercmd("STOR /dev_hdd0/packages/p")[0]
        data = os.urandom(3 << 20)
        s.sendall(data)
        time.sleep(0.5)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\1\0\0\0\0\0\0\0")
        s.close()
        with self.assertRaises(ftplib.error_temp):
            f.voidresp()
        have = (self.root / "dev_hdd0/packages/p").read_bytes()
        self.assertGreater(len(have), 2 << 20)
        self.assertEqual(have, data[:len(have)])
        self.put(f, "/dev_hdd0/packages/p", data[len(have):], len(have))
        self.assertEqual((self.root / "dev_hdd0/packages/p").read_bytes(), data)

    def test_console(self):
        f = self.ftp()
        self.assertEqual(f.getwelcome(), f"220 PS3Upload helper {VERSION}")
        info = f.sendcmd("XINFO")
        self.assertRegex(info, r"^211 cpu=61 rsx=57 fan=38 mode=0 policy=1 time=\d+ zone=-480 summer=0 choice=auto keep=0 trouble=0 itself=0 lead=0 mended=0 ended=0$")
        self.assertLess(abs(self.info(f)["time"] - time.time()), 3)
        f.sendcmd("XNOTE Hello there")
        f.sendcmd("XPOWER restart")
        self.said("TV: Hello there\n", "POWER 0x8201\n")
        f.encoding = "utf-8"
        f.sendcmd("XNOTE a" + "\u3042" * 150)
        self.until(lambda: len(self.err) > 2)
        self.assertEqual(self.err[2], "TV: a" + "\u3042" * 66 + "\n")

    def info(self, f):
        """What XINFO says, by name."""
        pairs = (x.split("=") for x in f.sendcmd("XINFO").split()[1:])
        return {k: int(v) if v.lstrip("-").isdigit() else v for k, v in pairs}

    def until(self, what, seconds=15):
        end = time.monotonic() + seconds
        while not what():
            self.assertLess(time.monotonic(), end, self.err)
            time.sleep(0.02)

    def said(self, *lines):
        """These, and nothing else. They come by another way than the helper's answers, so they may be later."""
        self.until(lambda: len(self.err) >= len(lines))
        self.assertEqual(self.err, list(lines))

    def again(self, **env):
        """The helper ends and starts once more, on the same drive."""
        self.p.stdin.close()
        self.assertEqual(self.p.wait(15), 0, self.err)
        self.reader.join()
        self.p.stdout.close()
        self.p.stderr.close()
        self.start(**env)

    LOADER = "/dev_hdd0/game/PSUP00001/USRDIR/loader.sprx"

    def installed(self, starts=False):
        """PS3Upload is on the PS3, and with `starts` it starts with it."""
        app = self.root / self.LOADER[1:]
        app.parent.mkdir(parents=True, exist_ok=True)
        app.touch()
        if starts:
            (self.root / "dev_hdd0/boot_plugins.txt").write_text(self.LOADER + "\n")

    def test_the_fan_needs_us_at_every_start(self):
        """A restart that we do not hear of leaves the fan at its last speed: seen on a real PS3 (2026-12-27)."""
        f, plugins = self.ftp(), self.root / "dev_hdd0/boot_plugins.txt"
        self.no(f, "XFAN 65", "nobody would look after the fan")  # not installed: it cannot start with the PS3
        self.said("FAN 3\n", "FAN 1\n", "FAN 1\n")
        self.assertEqual(self.info(f)["choice"], "auto")
        self.assertFalse((self.root / "dev_hdd0/tmp/ps3upload").exists())  # nothing is left of the try
        self.installed()
        f.sendcmd("XFAN balanced")
        self.assertEqual(f.sendcmd("XBOOT ask"), "200 on")
        self.no(f, "XBOOT off", "Let the PS3 decide about its fan first")
        # The restart: the fan is as it was, and nobody is behind it. It is the PS3's before we do anything else.
        (self.root / "policy").write_text("2")
        self.again()
        self.until(lambda: self.err[:2] == ["FAN 1\n", "FAN 1\n"])
        f = self.ftp()
        self.assertEqual((self.info(f)["choice"], self.info(f)["keep"], self.info(f)["policy"]), ("balanced", 0, 1))
        # What we turned on for the fan goes with it.
        f.sendcmd("XFAN auto")
        self.assertEqual((f.sendcmd("XBOOT ask"), plugins.read_text()), ("200 off", ""))
        # But not what somebody turned on, nor what the clock still needs.
        f.sendcmd("XFAN 65")
        f.sendcmd("XBOOT on")
        f.sendcmd("XFAN auto")
        self.assertEqual(f.sendcmd("XBOOT ask"), "200 on")
        f.sendcmd("XBOOT off")
        f.sendcmd("XFAN 65")
        f.sendcmd("XCLOCK auto on 0")
        f.sendcmd("XFAN auto")
        self.assertEqual(f.sendcmd("XBOOT ask"), "200 on")
        # A bad start took us out: the next helper does not go on with the fan.
        f.sendcmd("XFAN 65")
        plugins.write_text("")
        self.again()
        self.until(lambda: not (self.root / "dev_hdd0/tmp/ps3upload/fan.txt").exists())
        self.assertEqual(self.info(self.ftp())["choice"], "auto")

    def test_fan(self):
        self.installed()
        f = self.ftp()
        self.assertEqual(f.sendcmd("XFAN 65"), "200 65")
        self.assertTrue(" policy=2 " in f.sendcmd("XINFO"))
        self.assertEqual(f.sendcmd("XFAN auto"), "200 auto")
        for bad in ("XFAN", "XFAN 30", "XFAN 64", "XFAN 0x33", "XFAN 255"):
            with self.assertRaises(ftplib.error_perm):
                f.sendcmd(bad)
        self.said("FAN 3\n", "FAN 1\n")

    def test_the_fan_by_itself(self):
        self.installed()
        file = self.root / "dev_hdd0/tmp/ps3upload/fan.txt"
        f = self.ftp()
        self.assertEqual(f.sendcmd("XFAN balanced"), "200 balanced")
        self.assertEqual(file.read_text(), "balanced")
        i = self.info(f)
        self.assertEqual((i["choice"], i["keep"], i["policy"], i["trouble"]), ("balanced", 65, 2, 0))
        # So cool for ten minutes (they are twelve seconds here): the PS3 has it again. Then it gets warm.
        (self.root / "fan").write_text("85")
        (self.root / "heat").write_text("55")
        self.until(lambda: "FAN 1\n" in self.err, 40)
        self.assertEqual((self.info(f)["keep"], self.info(f)["choice"]), (0, "balanced"))
        self.assertTrue(file.exists())
        (self.root / "heat").write_text("77")
        self.until(lambda: self.err[-1:] == ["SPEED 0 2 248\n"])  # everything, until Cobra looks itself
        self.said("FAN 3\n", "FAN 1\n", "FAN 3\n", "SPEED 0 2 248\n")
        self.assertEqual(self.info(f)["keep"], 65)
        self.until(lambda: not (file.parent / "trying").exists())  # it went well
        # It is still chosen after a restart, and then the PS3 has the fan at first.
        self.again()
        f = self.ftp()
        self.until(lambda: "FAN 3\n" in self.err)
        self.assertEqual((self.info(f)["choice"], self.info(f)["keep"]), ("balanced", 65))
        f.sendcmd("XPOWER restart")
        self.until(lambda: any("POWER" in e for e in self.err))
        self.assertEqual(self.err[-3:], ["FAN 1\n", "FAN 1\n", "POWER 0x8201\n"])

    def test_a_degree_is_kept_after_a_restart(self):
        self.installed()
        self.ftp().sendcmd("XFAN 70")
        self.again()
        self.until(lambda: self.err == ["FAN 4\n"])
        f = self.ftp()
        self.assertEqual(self.info(f)["keep"], 70)
        # Somebody gives it back to the PS3: taken again three times, then it is left alone.
        for n in (2, 3, 4):
            (self.root / "policy").write_text("1")
            self.until(lambda: self.err.count("FAN 4\n") == n)
        (self.root / "policy").write_text("1")
        self.until(lambda: self.info(f)["trouble"] == 1)
        self.assertEqual((self.info(f)["keep"], self.info(f)["choice"]), (0, 70))
        self.assertEqual(f.sendcmd("XFAN auto"), "200 auto")
        self.assertFalse((self.root / "dev_hdd0/tmp/ps3upload/fan.txt").exists())
        self.assertEqual(self.info(f)["trouble"], 0)

    def test_a_ps3_that_does_not_give_its_fan(self):
        f = self.ftp()
        for what in ("smart", "65", "quiet"):
            with self.assertRaises(ftplib.error_perm):
                f.sendcmd(f"XFAN {what}")
        self.assertEqual(self.info(f)["choice"], "auto")
        self.assertFalse((self.root / "dev_hdd0/tmp/ps3upload/fan.txt").exists())

    def test_a_start_that_froze_is_not_repeated(self):
        ours = self.root / "dev_hdd0/tmp/ps3upload"
        ours.mkdir()
        for name, text in (("fan.txt", "65"), ("clock.txt", "on 0"), ("trying", "1")):
            (ours / name).write_text(text)
        self.again(FAKE_CLOCK="-900000000")
        f = self.ftp()
        self.until(lambda: self.info(f)["ended"] == 1)
        time.sleep(1)
        self.assertEqual((self.info(f)["choice"], self.info(f)["itself"], self.err), ("auto", 0, []))
        self.assertEqual(list(ours.iterdir()), [])

    def test_the_fan_file_can_be_anything(self):
        ours = self.root / "dev_hdd0/tmp/ps3upload"
        ours.mkdir()
        for text in ("", "auto", "99", "balanced and much more than fits into it", "\0\0"):
            (ours / "fan.txt").write_text(text)
            (ours / "clock.txt").write_text(text)
            self.again()
            time.sleep(0.4)
            i = self.info(self.ftp())
            self.assertEqual((i["choice"], i["itself"], self.err), ("auto", 0, []))

    def test_the_clock_is_set(self):
        f = self.ftp()
        now = int(time.time())
        self.assertRegex(f.sendcmd("XCLOCK ask"), r"^200 time=\d+ chip=1700000000 zone=60 summer=60$")
        self.assertLess(abs(self.info(f)["time"] + 3654 - now), 3)
        self.assertRegex(f.sendcmd(f"XCLOCK set {now + 7200}"), r"^200 time=")
        self.assertLess(abs(self.info(f)["time"] - 7200 - now), 3)
        for bad in ("XCLOCK", "XCLOCK set", "XCLOCK set 5", "XCLOCK set 1798329600x", "XCLOCK set 99999999999", "XCLOCK auto on", "XCLOCK auto on 9999", "XCLOCK auto on 5x"):
            with self.assertRaises(ftplib.error_perm):
                f.sendcmd(bad)
        (self.root / "started").touch()  # a game may count by it
        self.no(f, f"XCLOCK set {now}", "not in its menu")
        (self.root / "started").unlink()
        (self.root / "no_clock").touch()
        self.no(f, f"XCLOCK set {now}", "not in its menu")  # some seconds more after a game
        time.sleep(8)
        self.no(f, f"XCLOCK set {now}", "did not take the time")
        self.said("CLOCK\n", "CLOCK\n")

    def test_a_zone_that_is_not_told(self):
        f = self.ftp()
        self.assertNotIn("zone=", f.sendcmd("XINFO"))
        self.assertNotIn("zone=", f.sendcmd("XCLOCK ask"))

    def time_server(self, *says):
        """Answers one after the other: how many seconds it is wrong; `None`: not at all; bytes: just those."""
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.bind(("127.0.0.1", 0))
        self.addCleanup(s.close)
        self.asked = []

        def serve():
            while True:
                try:
                    data, to = s.recvfrom(200)
                except OSError:
                    return
                say = says[min(len(self.asked), len(says) - 1)]
                self.asked.append(data)
                if isinstance(say, bytes):
                    s.sendto(say, to)
                elif say is not None:
                    s.sendto(struct.pack(">BBbb12s8s8s8sII", 0x24, 2, 0, -20, bytes(12), bytes(8), data[40:48], bytes(8), (int(time.time()) + say + 2208988800) % 2**32, 0), to)
        threading.Thread(target=serve, daemon=True).start()
        return str(s.getsockname()[1])

    def test_a_lost_clock_is_set_from_the_network(self):
        lost = str(1104537600 - int(time.time()))  # 2005
        # One server says nothing, one something wrong, one is not a time server: two that agree are needed.
        port = self.time_server(None, 500000, b"x" * 48, 0, 0)
        self.again(FAKE_CLOCK=lost, FAKE_NTP=port)
        f = self.ftp()
        time.sleep(1)
        self.assertEqual((self.err, self.asked), ([], []))  # nobody chose it
        self.assertRegex(f.sendcmd("XCLOCK auto on 60"), "^200 time=")
        self.assertEqual((self.root / "dev_hdd0/tmp/ps3upload/clock.txt").read_text(), "on 60")
        self.until(lambda: self.info(f)["mended"] == 1, 40)
        self.assertLess(abs(self.info(f)["time"] + 3600 - time.time()), 4)  # so that the menu shows the right time
        self.until(lambda: len(self.err) > 1)
        self.assertEqual([e for e in self.err if e != "CLOCK\n"], ["TV: PS3Upload set the clock: the PS3 had lost the time.\n"])
        self.assertEqual(self.err.count("CLOCK\n"), 1)
        self.until(lambda: not (self.root / "dev_hdd0/tmp/ps3upload/trying").exists())
        # After the next power cut it does the same without anybody.
        self.again(FAKE_CLOCK=lost, FAKE_NTP=self.time_server(0))
        f = self.ftp()
        self.until(lambda: self.info(f)["mended"] == 1, 40)
        self.assertEqual((self.info(f)["itself"], self.info(f)["lead"]), (1, 60))
        f.sendcmd("XCLOCK auto off")
        self.again(FAKE_CLOCK=lost, FAKE_NTP=self.time_server(0))
        time.sleep(1)
        self.assertEqual((self.err, self.asked), ([], []))

    def test_a_clock_that_is_a_little_wrong_stays(self):
        ours = self.root / "dev_hdd0/tmp/ps3upload"
        ours.mkdir()
        (ours / "clock.txt").write_text("on -60")
        self.again(FAKE_CLOCK="-3654", FAKE_NTP=self.time_server(0))
        time.sleep(1.5)
        f = self.ftp()
        self.assertEqual((self.err, self.asked, self.info(f)["itself"], self.info(f)["lead"]), ([], [], 1, -60))
        said = dict(x.split("=") for x in f.sendcmd("XCLOCK net").split()[1:])  # only asks
        self.assertLess(abs(int(said["net"]) - int(said["time"]) - 3654), 3)
        self.assertEqual(self.err, [])

    def test_no_network_no_time(self):
        self.no(self.ftp(), "XCLOCK net", "No time server answered")

    def test_the_fan_in_a_pretend_ps3(self):
        exe = f"{self.dir.name}/fan_sim"
        subprocess.run([os.environ.get("CC", "cc"), "-g", "-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined", f"-I{HERE}/shim",
                        f"-I{HERE}/../common", str(HERE / "fan_sim.c"), "-o", exe, "-lpthread"], check=True)
        r = subprocess.run([exe], capture_output=True, text=True)
        self.assertEqual((r.returncode, r.stdout), (0, ""), r.stderr)

    def test_the_menu_installs_a_package(self):
        f = self.ftp()
        self.put(f, "/dev_hdd0/packages/a b.PKG", b"x")
        self.put(f, "/dev_hdd0/packages/a.txt", b"x")
        for bad in ("/dev_hdd0/packages/none.pkg", "/dev_hdd0/packages/a.txt", "/dev_hdd0/packages", ""):
            with self.assertRaises(ftplib.error_perm):
                f.sendcmd(f"XINSTALL {bad}")
        self.assertEqual(f.sendcmd("XINSTALL /dev_hdd0/packages/a b.PKG"), "200 OK")
        self.said("PAGE\n", "INSTALL /dev_hdd0/packages/a b.PKG\n")

    def test_other_peoples_plugins_are_never_lost(self):
        """After a bad start on a full drive the whole list is put aside. Then somebody turns our start on again."""
        hdd = self.root / "dev_hdd0"
        (hdd / "game/PSUP00001/USRDIR").mkdir(parents=True, exist_ok=True)
        (hdd / "game/PSUP00001/USRDIR/loader.sprx").write_bytes(b"x")
        (hdd / "boot_plugins.txt").unlink(missing_ok=True)
        theirs = "/dev_hdd0/plugins/webftp_server.sprx\n"
        (hdd / "boot_plugins.txt.old").write_text(theirs)
        f = self.ftp()
        self.assertEqual(f.sendcmd("XBOOT on"), "200 on")
        self.assertEqual((hdd / "boot_plugins.txt.old").read_text(), theirs)
        self.assertIn("loader.sprx", (hdd / "boot_plugins.txt").read_text())

    def no(self, f, line, why):
        with self.assertRaises(ftplib.error_perm) as e:
            f.sendcmd(line)
        self.assertIn(why, str(e.exception))

    def test_the_tests_touch_only_the_pretend_drives(self):
        with tempfile.TemporaryDirectory() as real:
            kept = pathlib.Path(real, "kept")
            kept.write_text("mine")
            (self.root / "dev_usb000/link").symlink_to(real)
            p = subprocess.Popen([self.exe], env={**os.environ, "FAKE_PS3": str(self.root)}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            port = int(p.stdout.readline().split()[1])
            f = ftplib.FTP()
            f.connect("127.0.0.1", port, timeout=10)
            f.login()
            with self.assertRaises((EOFError, OSError)):
                f.sendcmd("DELE /dev_usb000/link/kept")
            f.close()
            self.assertIn("LEADS OUT", p.communicate()[1])
            self.assertNotEqual(p.returncode, 0)
            self.assertEqual(kept.read_text(), "mine")

    def test_parts_of_files(self):
        f = self.ftp()
        data = os.urandom(700000)
        self.put(f, "/dev_hdd0/packages/x", data)
        for at, n in ((0, 1), (0, 262144), (5, 262145), (699990, 100), (300000, 0)):
            f.sendcmd(f"XPART {n}")
            self.assertEqual(self.get(f, "/dev_hdd0/packages/x", at), data[at:at + n] if n else data[at:])
        f.sendcmd("XPART 3")
        f.sendcmd("SIZE /dev_hdd0/packages/x")  # forgotten: something else came between
        self.assertEqual(self.get(f, "/dev_hdd0/packages/x"), data)

    def test_games(self):
        f = self.ftp()
        menu = self.root / "dev_flash/vsh/resource/explore/xmb"
        menu.mkdir(parents=True)
        (menu / "category_game.xml").write_text("<Pair key='x'>seg_device</Pair>")
        game = self.root / "dev_hdd0/game/BLUS30000/USRDIR"
        game.mkdir(parents=True)
        self.no(f, "XGAME start /dev_hdd0/game/BLUS30000", "nothing to start")
        (game / "EBOOT.BIN").write_bytes(b"1")
        self.no(f, "XGAME start /dev_hdd0/game/BLUS30000", "no item")
        (menu / "category_game.xml").write_text("<Pair key='x'>seg_gamedebug</Pair>")
        for bad in ("/dev_hdd0/game", "/dev_hdd0/game/BLUS30000/USRDIR", "/dev_usb000/x"):
            self.no(f, f"XGAME start {bad}", "not a game")
        self.no(f, "XGAME", "501")
        self.assertEqual(f.sendcmd("XGAME ask"), "200 menu")
        self.assertEqual(f.sendcmd("XGAME close"), "200 menu")
        self.assertEqual(self.err, [])
        self.assertEqual(f.sendcmd("XGAME start /dev_hdd0/game/BLUS30000"), "200 started")
        self.said("MAP /app_home -\n", "MAP /app_home/PS3_GAME -\n", "MAP /app_home/PS3_GAME /dev_hdd0/game/BLUS30000\n", "MENU close_all_list\n",
                                    "MENU focus_category game\n", "MENU focus_segment_index seg_gamedebug\n", "MENU exec_push\n")
        # Nothing is asked of a game that has only just started.
        (self.root / "game_plugin").touch()
        self.err.clear()
        self.assertEqual(f.sendcmd("XGAME ask"), "200 game")
        self.no(f, "XGAME start /dev_hdd0/game/BLUS30000", "not in its menu")
        self.no(f, "XGAME disc", "not in its menu")
        self.no(f, "XDISC out", "not in its menu")
        self.assertEqual(self.err, [])
        time.sleep(8.1)
        for _ in range(3):
            self.assertEqual(f.sendcmd("XGAME ask"), "200 game BLUS30000 A Game in two lines")
        self.said("INFO\n")  # once
        self.no(f, "XGAME close BLES99999", "Another game runs by now: A Game")
        self.assertEqual(f.sendcmd("XGAME close BLUS30000"), "200 menu")
        self.said("INFO\n", "EXIT 0\n")
        # For some seconds nobody looks for the menu's parts.
        began = time.monotonic()
        self.assertEqual(f.sendcmd("XGAME ask"), "200 busy")
        self.until(lambda: f.sendcmd("XGAME ask") == "200 menu", 12)
        self.assertGreater(time.monotonic() - began, 5)
        (self.root / "no_start").touch()
        self.no(f, "XGAME start /dev_hdd0/game/BLUS30000", "did not start it")
        # Another game in place of the one it knew: nothing of the old one is said, and closing waits until it runs well.
        (self.root / "started").touch()
        self.err.clear()
        f.sendcmd("XGAME ask")
        (self.root / "another").touch()
        self.assertEqual(f.sendcmd("XGAME ask"), "200 game")
        self.assertEqual(self.err, [])
        began = time.monotonic()
        self.assertEqual(f.sendcmd("XGAME close BLUS30000"), "200 menu")
        self.assertGreater(time.monotonic() - began, 6)

    def test_what_another_device_sends_stays(self):
        a = self.ftp()
        a.sendcmd("MKD /dev_hdd0/packages/big")
        self.put(a, "/dev_hdd0/packages/big/x.ps3up1-1", b"half of it")
        (self.root / "next_is_another").touch()
        b = self.ftp()
        b.sendcmd("XFROM /dev_hdd0/packages/other") if (self.root / "dev_hdd0/packages/other").write_bytes(b"1") else None
        for line in ("DELE /dev_hdd0/packages/big/x.ps3up1-1", "RMD /dev_hdd0/packages/big", "RNFR /dev_hdd0/packages/big",
                     "STOR /dev_hdd0/packages/big/x.ps3up1-1", "XCOPY 0 1 /dev_hdd0/packages/big/x.ps3up1-1"):
            self.no(b, line, "Another device")
        self.assertTrue((self.root / "dev_hdd0/packages/big/x.ps3up1-1").exists())
        self.ftp().sendcmd("DELE /dev_hdd0/packages/big/x.ps3up1-1")  # the same computer knows what it does
        a.quit()
        time.sleep(0.2)
        b.sendcmd("RMD /dev_hdd0/packages/big")

    def test_discs(self):
        f = self.ftp()
        discs, usb, icon = self.root / "dev_hdd0/PS3ISO", self.root / "dev_usb000/PS3ISO", self.root / "dev_hdd0/tmp/game"
        for d in (discs, usb, icon):
            d.mkdir(parents=True)
        (icon / "ICON0.PNG").touch()
        (discs / "a b.iso").write_bytes(b"1" * 5000)
        (discs / "small.iso").write_bytes(b"1")
        for n in (0, 1, 2, 4):
            (usb / f"big.iso.{n}").write_bytes(b"1" * 5000)
        self.assertEqual(f.sendcmd("XDISC ask"), "200 none")
        for bad in ("/dev_hdd0/PS3ISO/none.iso", "/dev_hdd0/PS3ISO/small.iso", "/dev_hdd0/PS3ISO", "", "/dev_flash/x"):
            self.no(f, f"XDISC ps3 {bad}", "not a disc image")
        self.no(f, "XDISC psp /x", "501")
        self.assertEqual(self.err, [])
        self.assertEqual(f.sendcmd("XDISC ps3 /dev_hdd0/PS3ISO/a b.iso"), "200 loaded")
        unmapped = ["MAP /dev_bdvd/PS3_GAME -\n", "MAP /dev_bdvd -\n", "MAP //dev_bdvd -\n"]
        self.said(*unmapped, "EVENT 4 0\n", "EVENT 8 0\n", "DISC 7024 /dev_hdd0/PS3ISO/a b.iso\n", "EVENT 7 0\n", "EVENT 3 0\n")
        self.assertFalse((icon / "ICON0.PNG").exists())  # the one of the disc before
        self.assertEqual(f.sendcmd("XDISC ask"), "200 ps3 /dev_hdd0/PS3ISO/a b.iso")
        # Another one takes its place; a large one is in parts.
        self.assertEqual(f.sendcmd("XDISC ps3 /dev_usb000/PS3ISO/big.iso.0"), "200 loaded")
        self.until(lambda: "DISC 7024 /dev_usb000/PS3ISO/big.iso.0 /dev_usb000/PS3ISO/big.iso.1 /dev_usb000/PS3ISO/big.iso.2\n" in self.err)
        (icon / "ICON0.PNG").touch()
        self.err.clear()
        self.assertEqual(f.sendcmd("XGAME disc"), "200 started")
        self.said("MENU close_all_list\n", "MENU focus_category game\n", "MENU focus_segment_index seg_device\n", "MENU exec_push\n")
        (self.root / "started").unlink()
        self.until(lambda: f.sendcmd("XGAME ask") == "200 menu")
        # Music tracks; the PS2.
        self.assertEqual(f.sendcmd("XDISC ps1 0,1200,80000 /dev_hdd0/PS3ISO/a b.iso"), "200 loaded")
        self.assertFalse((self.root / "dev_bdvd").exists())  # and it starts all the same
        self.assertEqual(f.sendcmd("XGAME disc"), "200 started")
        (self.root / "started").unlink()
        self.until(lambda: f.sendcmd("XGAME ask") == "200 menu")
        many = ",".join(str(i * 4000) for i in range(99))
        self.assertEqual(f.sendcmd(f"XDISC ps1 {many} /dev_hdd0/PS3ISO/a b.iso"), "200 loaded")
        self.until(lambda: len(self.err) > 2 and " 99/10/392000\n" in self.err[-3])
        self.assertEqual(f.sendcmd("XDISC ps2 /dev_hdd0/PS3ISO/a b.iso"), "200 loaded")
        self.assertEqual([x for x in self.err if x.startswith("DISC") and " 99/10/" not in x], ["DISC 7027 /dev_hdd0/PS3ISO/a b.iso 1/14/0 2/10/1200 3/10/80000\n", "DISC 7028 /dev_hdd0/PS3ISO/a b.iso 1/14/0\n"])
        self.assertEqual(f.sendcmd("XDISC out"), "200 out")
        self.assertEqual(f.sendcmd("XDISC ask"), "200 none")
        self.no(f, "XGAME disc", "no disc")
        (self.root / "bad_disc").touch()
        self.no(f, "XDISC bd /dev_hdd0/PS3ISO/a b.iso", "did not take")
        self.assertEqual(f.sendcmd("XDISC ask"), "200 none")

    def test_a_menu_that_takes_its_time(self):
        """The menu calls back after we gave up waiting: until then nothing new, and the helper stays where it is."""
        f = self.ftp()
        self.put(f, "/dev_hdd0/packages/a.pkg", b"x")
        for why in ("550 The PS3's menu did not answer", "550 The PS3 installs something already"):
            with self.assertRaises(ftplib.error_perm) as e:
                f.sendcmd("XINSTALL /dev_hdd0/packages/a.pkg")
            self.assertEqual(str(e.exception), why)
        self.p.stdin.close()
        self.assertEqual(self.p.wait(14), 0)
        self.reader.join()
        self.said("STAYS\n", "PAGE\n", "INSTALL /dev_hdd0/packages/a.pkg\n")

    def test_a_newer_loader_takes_its_place(self):
        f, app = self.ftp(), self.root / "dev_hdd0/game/PSUP00001/USRDIR/loader.sprx"
        app.parent.mkdir(parents=True)
        (self.root / "dev_hdd0/tmp/ps3upload").mkdir(parents=True)
        app.write_bytes(b"new loader")
        st = app.stat()
        running = self.root / "dev_hdd0/tmp/ps3upload/running"
        running.write_bytes(struct.pack("=QQ", st.st_size, int(st.st_mtime)))
        self.assertEqual(f.sendcmd("XLOADER"), "200 same")
        running.write_bytes(struct.pack("=QQ", 5, 5))
        (self.root / "game_plugin").touch()  # not while something starts
        with self.assertRaises(ftplib.error_perm):
            f.sendcmd("XLOADER")
        self.assertEqual(self.err, [])
        (self.root / "game_plugin").unlink()
        self.assertEqual(f.sendcmd("XLOADER"), "200 slot 6")
        self.said("UNLOAD 1\n", "LOAD /dev_hdd0/game/PSUP00001/USRDIR/loader.sprx\n")

    def test_stops_while_a_computer_does_not_read(self):
        (self.root / "dev_hdd0/packages/big").write_bytes(bytes(30 << 20))
        s = self.ftp().ntransfercmd("RETR /dev_hdd0/packages/big")[0]
        self.addCleanup(s.close)
        time.sleep(1)
        began = time.monotonic()
        self.p.stdin.close()
        self.assertEqual(self.p.wait(14), 0)
        self.assertLess(time.monotonic() - began, 12)

    def test_start_at_boot(self):
        f = self.ftp()
        ours, file = "/dev_hdd0/game/PSUP00001/USRDIR/loader.sprx", self.root / "dev_hdd0/boot_plugins.txt"
        self.assertEqual(f.sendcmd("XBOOT ask"), "200 off")
        with self.assertRaises(ftplib.error_perm):
            f.sendcmd("XBOOT on")  # not installed
        (self.root / ours[1:]).parent.mkdir(parents=True)
        (self.root / ours[1:]).touch()
        self.assertEqual(f.sendcmd("XBOOT on"), "200 on")
        self.assertEqual(file.read_text(), ours + "\n")
        self.assertEqual(f.sendcmd("XBOOT off"), "200 off")
        self.assertEqual(file.read_text(), "")
        file.write_text("/dev_hdd0/plugins/webftp_server.sprx")
        self.assertEqual(f.sendcmd("XBOOT on"), "200 on")
        self.assertEqual(f.sendcmd("XBOOT on"), "200 on")
        self.assertEqual(file.read_text(), f"/dev_hdd0/plugins/webftp_server.sprx\n{ours}\n")
        self.assertEqual((self.root / "dev_hdd0/boot_plugins.txt.old").read_text(), "/dev_hdd0/plugins/webftp_server.sprx")
        self.assertEqual(f.sendcmd("XBOOT ask"), "200 on")
        self.assertEqual(f.sendcmd("XBOOT off"), "200 off")
        self.assertEqual(file.read_text(), "/dev_hdd0/plugins/webftp_server.sprx\n")

    def test_play_plugin(self):
        f = self.ftp()
        with self.assertRaises(ftplib.error_perm):
            f.sendcmd("XPLAY start")
        f.mkd("/dev_hdd0/tmp/ps3upload")
        self.put(f, "/dev_hdd0/tmp/ps3upload/play.sprx", b"plugin")
        self.assertEqual(f.sendcmd("XPLAY start"), "200 slot 6")
        self.assertEqual(f.sendcmd("XPLAY start"), "200 slot 6")  # the old one is stopped first
        self.assertEqual(f.sendcmd("XPLAY stop"), "200 OK")
        time.sleep(0.1)
        self.until(lambda: len(self.err) > 4)
        self.assertEqual([x.split()[0] for x in self.err], ["LOAD", "LOAD", "UNLOAD", "LOAD", "UNLOAD"])
        # Somebody's own plugin beside it: each has a place of its own.
        self.assertEqual(f.sendcmd("XPLAY start"), "200 slot 6")
        self.put(f, "/dev_hdd0/tmp/ps3upload/run.sprx", b"mine")
        self.assertEqual(f.sendcmd("XRUN stop"), "200 OK")  # none yet
        self.assertEqual(f.sendcmd("XRUN start"), "200 slot 5")
        self.assertEqual(f.sendcmd("XRUN start"), "200 slot 5")
        self.assertEqual(f.sendcmd("XPLAY stop"), "200 OK")

    def test_one_that_hangs_up_turns_nobody_away(self):
        for _ in range(3):
            cut_off(self.port)
            time.sleep(0.15)
            self.assertTrue(self.ftp().getwelcome().startswith("220 "))

    def test_rubbish(self):
        for data in (b"\0" * 5000, b"\n" * 300, os.urandom(3000), b"STOR " + b"a/" * 300 + b"\r\n", b"CWD " + b"b" * 630 + b"\r\n", b"RNTO /x\r\nMLSD\r\nSTOR /dev_hdd0/x\r\nPASV x\r\n"):
            with socket.create_connection(("127.0.0.1", self.port), timeout=20) as s:
                s.sendall(data)
                time.sleep(0.05)
        self.ftp().cwd("/dev_hdd0")

    def test_many(self):
        held = [self.ftp() for _ in range(4)]
        with self.assertRaises(ftplib.error_temp):
            self.ftp()
        held[0].quit()
        time.sleep(0.5)
        self.ftp().cwd("/dev_hdd0")

    def test_with_the_engine(self):
        engine = HERE / "../../engine/target/debug/ps3upload-engine"
        if not engine.exists():
            self.skipTest("cargo build in engine/ first")
        os.environ["ENGINE"] = str(engine)
        import json
        import urllib.request
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t)
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                port = s.getsockname()[1]

            def start():
                p = subprocess.Popen([engine], env={**os.environ, "PS3UPLOAD_PORT": str(port), "PS3UPLOAD_STATE_DIR": str(t / "state")}, stdout=subprocess.DEVNULL)
                for _ in range(200):
                    try:
                        ask("GET", "/version")
                        return p
                    except OSError:
                        time.sleep(0.05)
                raise AssertionError("the engine did not start")

            def ask(method, path, body=None):
                r = urllib.request.Request(f"http://127.0.0.1:{port}/api{path}", method=method, data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
                with urllib.request.urlopen(r, timeout=30) as a:
                    return json.load(a)

            def until(id, *states):
                end = time.monotonic() + 40
                while True:
                    j = next(j for j in ask("GET", "/transfers") if j["id"] == id)
                    if j["status"] in states:
                        return j
                    self.assertLess(time.monotonic(), end, j)
                    time.sleep(0.03)

            src = t / "app"
            for i, n in enumerate((0, 1, 70000, 5 << 20, 9 << 20)):
                (src / f"d{i % 2}").mkdir(parents=True, exist_ok=True)
                (src / f"d{i % 2}/f{i}").write_bytes(os.urandom(n))
            p = start()
            try:
                c = ask("POST", "/consoles", {"host": "127.0.0.1", "helper_port": self.port})["id"]
                status = ask("GET", f"/consoles/{c}/status")
                self.assertEqual((status["helper"], status["sensors"]["cpu_c"], status["sensors"]["fan_percent"]), (VERSION, 61, 38))
                self.assertEqual(sorted(v["path"] for v in status["volumes"]), ["/dev_hdd0", "/dev_usb000"])
                self.assertIs(status["starts_with_ps3"], False)
                app = self.root / "dev_hdd0/game/PSUP00001/USRDIR/loader.sprx"
                app.parent.mkdir(parents=True)
                app.touch()
                ask("POST", f"/consoles/{c}/boot", {"on": True})
                self.assertIs(ask("GET", f"/consoles/{c}/status")["starts_with_ps3"], True)
                ask("POST", f"/consoles/{c}/boot", {"on": False})
                self.assertIs(ask("GET", f"/consoles/{c}/status")["starts_with_ps3"], False)
                id = ask("POST", "/transfers", {"kind": "upload", "console": c, "source": str(src), "into": "/dev_hdd0/game", "options": {"verify": True}})["id"]
                for _ in range(8):  # killed at any moment
                    time.sleep(random.random() * 0.15)
                    p.kill()
                    p.wait()
                    p = start()
                    if until(id, "paused", "done")["status"] == "paused":
                        ask("POST", f"/transfers/{id}/resume")
                self.assertEqual(until(id, "done", "failed")["status"], "done")
                for f in src.rglob("*"):
                    if f.is_file():
                        self.assertEqual(f.read_bytes(), (self.root / "dev_hdd0/game/app" / f.relative_to(src)).read_bytes())
                self.assertEqual([x for x in self.root.rglob("*.ps3up*")], [])
                ask("POST", f"/consoles/{c}/notify", {"message": "Hi"})
                ask("POST", f"/consoles/{c}/power", {"action": "restart"})
                time.sleep(0.3)
                self.until(lambda: any(e.startswith("POWER") for e in self.err))
                self.assertEqual([e for e in self.err if e.startswith(("TV", "POWER"))], ["TV: Hi\n", "POWER 0x8201\n"])
            finally:
                p.kill()
                p.wait()

    def with_a_loader(self, running=None, app_installed=False):
        """The engine, a stand-in for the loader that starts the real helper, and maybe an old helper that runs already."""
        engine, plugin = HERE / "../../engine/target/debug/ps3upload-engine", HERE / "../dist/helper.sprx"
        if not engine.exists() or not plugin.exists():
            self.skipTest("make -C ps3 and cargo build in engine/ first")
        import json
        import urllib.request
        while True:
            loader = socket.create_server(("127.0.0.1", 0))
            try:
                names = socket.create_server(("127.0.0.1", loader.getsockname()[1] + 120))
                break
            except (OSError, OverflowError):
                loader.close()
        self.addCleanup(loader.close)
        self.addCleanup(names.close)
        ports = []
        for _ in range(2):
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                ports.append(s.getsockname()[1])
        self.api = f"http://127.0.0.1:{ports[1]}/api"
        got, runs = [], []

        def run(exe):
            for h in runs:
                h.stdin.close()
                h.wait(15)
            runs[:] = [subprocess.Popen([exe], env={**os.environ, "FAKE_PS3": str(self.root), "FAKE_PORT": str(ports[0])}, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)]
            time.sleep(0.3)

        def take_plugins():
            while True:
                try:
                    c, _ = loader.accept()
                except OSError:
                    return
                with c:
                    data = b""
                    while len(data) < plugin.stat().st_size:
                        data += c.recv(65536)
                    got.append(data)
                    run(self.exe)
                    c.sendall(b"OK slot 6\n")

        def say_name():
            while True:
                try:
                    c, _ = names.accept()
                except OSError:
                    return
                with c:
                    c.sendall(b"PS3Upload loader 0.0.0\n")
        for f in (take_plugins, say_name):
            threading.Thread(target=f, daemon=True).start()
        if running:
            run(running)
        in_app = self.root / "dev_hdd0/game/PSUP00001/USRDIR/loader.sprx"
        if app_installed:
            in_app.parent.mkdir(parents=True)
            in_app.write_bytes(b"old loader")

        def ask(method, path, body=None):
            r = urllib.request.Request(f"http://127.0.0.1:{ports[1]}/api{path}", method=method, data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
            with urllib.request.urlopen(r, timeout=30) as a:
                return json.load(a)
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        # The small packages wait in Package Manager here; test_the_menu_installs_a_package has the other way.
        p = subprocess.Popen([engine], env={**os.environ, "PS3UPLOAD_PORT": str(ports[1]), "PS3UPLOAD_STATE_DIR": t.name, "PS3UPLOAD_INSTALL_BY_ITSELF": getattr(self, "BY_ITSELF", "1")}, stdout=subprocess.DEVNULL)

        def stop():
            p.kill()
            p.wait()
            for h in runs:
                h.stdin.close()
                h.wait(15)
        self.addCleanup(stop)
        for _ in range(200):
            try:
                ask("GET", "/version")
                break
            except OSError:
                time.sleep(0.05)
        c = ask("POST", "/consoles", {"host": "127.0.0.1", "helper_port": ports[0], "loader_port": loader.getsockname()[1]})["id"]
        return ask, c, got, plugin.read_bytes(), in_app

    def test_the_engine_starts_it_through_the_loader(self):
        ask, c, got, plugin, in_app = self.with_a_loader()
        self.assertEqual(ask("GET", f"/consoles/{c}/status")["helper"], VERSION)
        self.assertEqual(got, [plugin])
        ask("GET", f"/consoles/{c}/files?path=/dev_hdd0")
        self.assertEqual(len(got), 1)  # it runs: not sent again
        self.assertFalse(in_app.exists())  # no app there to renew

    def test_the_engine_replaces_old_ones(self):
        old = f"{self.dir.name}/old"
        subprocess.run([os.environ.get("CC", "cc"), '-DVERSION="0.0.0"', f"-I{HERE}/shim", f"-I{HERE}/../common", str(HERE / "../helper/source/main.c"),
                        str(HERE / "helper_host.c"), "-o", old, "-lpthread"], check=True)
        ask, c, got, plugin, in_app = self.with_a_loader(running=old, app_installed=True)
        self.assertEqual(ask("GET", f"/consoles/{c}/files?path=/dev_hdd0")["path"], "/dev_hdd0")  # an old one works too
        self.assertEqual(got, [])
        with tempfile.NamedTemporaryFile(suffix=".bin") as f:  # a paused transfer does not hold it up
            os.truncate(f.name, 300 << 20)
            id = ask("POST", "/transfers", {"kind": "upload", "console": c, "source": f.name, "into": "/dev_hdd0/packages"})["id"]
            ask("POST", f"/transfers/{id}/pause")
            while next(j for j in ask("GET", "/transfers") if j["id"] == id)["status"] != "paused":
                time.sleep(0.02)
            self.assertEqual(ask("GET", f"/consoles/{c}/status")["helper"], VERSION)
        self.assertEqual(got, [plugin])
        self.assertEqual(in_app.read_bytes(), (HERE / "../dist/loader.sprx").read_bytes())
        self.assertEqual([f.name for f in in_app.parent.iterdir()], ["loader.sprx"])
        self.assertEqual(ask("GET", f"/consoles/{c}/status")["helper"], VERSION)
        self.assertEqual(len(got), 1)


class Installs(Helper):
    """Packages, with the real engine."""

    BY_ITSELF = "0"

    def setUp(self):
        super().setUp()
        self.t = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(__import__("shutil").rmtree, self.t)
        self.ask, self.c, *_ = self.with_a_loader(running=self.exe)

    def install(self, raw, during=None):
        (self.t / "x.pkg").write_bytes(raw)
        id = self.ask("POST", "/transfers", {"kind": "upload", "console": self.c, "source": str(self.t / "x.pkg"), "into": "/dev_hdd0/packages", "options": {"install": True, "verify": True}})["id"]
        if during:
            during(id)
        return self.until(id)

    def until(self, id, what=("done", "failed", "cancelled")):
        end = time.monotonic() + 40
        while True:
            j = next(j for j in self.ask("GET", "/transfers") if j["id"] == id)
            if j["status"] in what:
                return j
            self.assertLess(time.monotonic(), end, j)
            time.sleep(0.02)

    def hdd(self, path):
        return self.root / "dev_hdd0" / path

    def tasks(self):
        return sorted(p.name for p in self.hdd("vsh/game_pkg").iterdir()) if self.hdd("vsh/game_pkg").exists() else []

    ID = "UP0001-TEST00001_00-0000000000000000"

    def send(self, source, into="/dev_hdd0/packages", kind="upload", during=None, **options):
        id = self.ask("POST", "/transfers", {"kind": kind, "console": self.c, "source": str(source), "into": into, "options": options})["id"]
        if during:
            during(id)
        return self.until(id)

    def test_a_wrong_byte_on_the_way(self):
        data = os.urandom(3 << 20)
        (self.t / "a").write_bytes(data)
        (self.root / "spoil_the_network").touch()
        j = self.send(self.t / "a")
        self.assertEqual((j["status"], (self.root / "spoil_the_network").exists()), ("done", False), j)
        self.assertEqual(self.hdd("packages/a").read_bytes(), data)
        self.assertEqual([x.name for x in self.hdd("packages").iterdir()], ["a"])

    def test_a_wrong_byte_on_the_drive(self):
        data = os.urandom(3 << 20)
        (self.t / "a").write_bytes(data)
        (self.root / "spoil_the_drive").touch()
        self.assertEqual(self.send(self.t / "a")["status"], "done")
        self.assertNotEqual(self.hdd("packages/a").read_bytes(), data)  # only a full check finds it
        (self.root / "spoil_the_drive").touch()
        self.assertEqual(self.send(self.t / "a", verify=True)["status"], "done")
        self.assertEqual(self.hdd("packages/a").read_bytes(), data)

    def test_after_a_power_cut(self):
        """Something in the middle of what was there is wrong: it goes on from the last right piece."""
        size = 200 << 20
        data = os.urandom(1 << 20) * (size >> 20)
        (self.t / "a").write_bytes(data)

        def spoil(id):
            while self.until(id, ("queued", "running", "done"))["bytes_done"] < 120 << 20:
                pass
            self.ask("POST", f"/transfers/{id}/pause")
            self.until(id, ("paused",))
            part = next(self.hdd("packages").glob("a.ps3up*"))
            self.had = part.stat().st_size
            with open(part, "r+b") as f:
                f.seek(self.had - 5000)
                f.write(b"wrong")
            self.ask("POST", f"/transfers/{id}/resume")
            low = size
            while True:
                j = self.until(id, ("queued", "running", "done"))
                if j["status"] == "done":
                    break
                if j["status"] == "running" and j["bytes_done"] > 0:
                    low = min(low, j["bytes_done"])
            self.low = low
        self.assertEqual(self.send(self.t / "a", during=spoil)["status"], "done")
        self.assertEqual(self.hdd("packages/a").read_bytes(), data)
        self.assertGreater(self.low, self.had - (70 << 20))  # not from the start

    def test_copies_on_the_ps3(self):
        game = self.hdd("game/G")
        files = {"PARAM.SFO": b"sfo", "USRDIR/big": os.urandom(20 << 20), "USRDIR/none": b"", "USRDIR/deep/x y": b"x" * 5000}
        for name, body in files.items():
            (game / name).parent.mkdir(parents=True, exist_ok=True)
            (game / name).write_bytes(body)
        usb = self.root / "dev_usb000"
        same = lambda at: {str(p.relative_to(at)): p.read_bytes() for p in at.rglob("*") if p.is_file()} == files

        def pause(id):
            time.sleep(0.03)
            self.ask("POST", f"/transfers/{id}/pause")
            if self.until(id, ("paused", "done"))["status"] == "paused":
                self.ask("POST", f"/transfers/{id}/resume")
        j = self.send("/dev_hdd0/game/G", "/dev_usb000/games", "copy", during=pause, verify=True)
        self.assertEqual((j["status"], j["kind"], j["dest"]), ("done", "copy", "/dev_usb000/games/G"), j)
        self.assertTrue(same(usb / "games/G") and same(game))
        self.assertEqual(self.ask("GET", f"/consoles/{self.c}/size?path=/dev_usb000/games"), {"bytes": sum(map(len, files.values())), "files": 4, "folders": 3, "whole": True})
        # Moved, over what is there: the source goes only when all of it is right.
        (self.root / "spoil_the_drive").touch()
        j = self.send("/dev_hdd0/game/G", "/dev_usb000/games", "copy", moves=True)
        self.assertEqual(j["status"], "failed", j)
        self.assertTrue(same(game))
        self.ask("POST", f"/transfers/{j['id']}/resume")
        self.assertEqual(self.until(j["id"])["status"], "done")
        self.assertTrue(same(usb / "games/G"))
        self.assertFalse(game.exists())
        # One file; into itself; what the PS3 needs.
        (usb / "one").write_bytes(b"1")
        self.assertEqual(self.send("/dev_usb000/one", "/dev_hdd0/packages", "copy", moves=True)["status"], "done")
        self.assertEqual((self.hdd("packages/one").read_bytes(), (usb / "one").exists()), (b"1", False))
        for source, into, options in (("/dev_usb000/games", "/dev_usb000/games/G", {}), ("/dev_usb000/games", "/dev_usb000", {}), ("/dev_usb000", "/dev_hdd0", {}),
                                      ("/dev_usb000/games", "/dev_flash", {}), ("/dev_hdd0/home/00000001", "/dev_usb000", {"moves": True})):
            with self.assertRaises(urllib.error.HTTPError, msg=(source, into)) as e:
                self.send(source, into, "copy", **options)
            e.exception.close()

    def paused_copy(self, source, into, at, **options):
        """A copy that is stopped once it has `at` bytes."""
        id = self.ask("POST", "/transfers", {"kind": "copy", "console": self.c, "source": source, "into": into, "options": options})["id"]
        while self.until(id, ("queued", "running", "done"))["bytes_done"] < at:
            pass
        self.ask("POST", f"/transfers/{id}/pause")
        self.assertEqual(self.until(id, ("paused", "done"))["status"], "paused")
        return id

    def go_on(self, id):
        self.ask("POST", f"/transfers/{id}/resume")
        return self.until(id)

    @staticmethod
    def spoil(path, at):
        with open(path, "r+b") as f:
            f.seek(at)
            f.write(b"wrong")

    def test_a_move_that_was_paused_loses_nothing(self):
        usb, big = self.root / "dev_usb000", os.urandom(1 << 20) * 400
        game = self.hdd("game/G")
        game.mkdir(parents=True)
        # A finished file and the unfinished one are spoiled meanwhile, with their sizes as they were.
        (game / "a").write_bytes(b"a" * 5000)
        (game / "b").write_bytes(big)
        id = self.paused_copy("/dev_hdd0/game/G", "/dev_usb000", 100 << 20, moves=True)
        self.spoil(usb / "G/a", 100)
        self.spoil(next((usb / "G").glob("b.ps3up*")), 20 << 20)
        self.assertEqual(self.go_on(id)["status"], "done")
        self.assertEqual(((usb / "G/a").read_bytes(), (usb / "G/b").read_bytes() == big, game.exists()), (b"a" * 5000, True, False))
        # Two with the same goal.
        other = os.urandom(1 << 20) * 400
        for name, body in (("one", big), ("two", other)):
            (usb / name).mkdir()
            (usb / name / "x").write_bytes(body)
        first = self.paused_copy("/dev_usb000/one/x", "/dev_hdd0/packages", 60 << 20, moves=True)
        second = self.paused_copy("/dev_usb000/two/x", "/dev_hdd0/packages", 60 << 20, moves=True)
        self.assertEqual(self.go_on(first)["status"], "done")
        self.assertTrue(self.hdd("packages/x").read_bytes() == big)
        self.assertEqual(self.go_on(second)["status"], "done")
        self.assertTrue(self.hdd("packages/x").read_bytes() == other)
        # Another file in place of the original, as large as it.
        (usb / "x").write_bytes(big)
        id = self.paused_copy("/dev_usb000/x", "/dev_hdd0/packages", 60 << 20, moves=True)
        (usb / "x").write_bytes(other)
        os.utime(usb / "x", (1e9, 1e9))
        j = self.go_on(id)
        self.assertEqual((j["status"], "changed" in j["message"]), ("failed", True), j)
        self.assertTrue((usb / "x").read_bytes() == other)

    def test_copies_that_are_refused(self):
        usb = self.root / "dev_usb000"
        (usb / "X/X/X").mkdir(parents=True)
        (usb / "X/X/f").write_bytes(b"outer")
        (usb / "X/X/X/f").write_bytes(b"inner")
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.send("/dev_usb000/X/X", "/dev_usb000", "copy")
        e.exception.close()
        self.assertEqual((usb / "X/X/f").read_bytes(), b"outer")
        # A folder that cannot be read to its end is not copied as if that were all.
        bad = self.hdd("game/BAD")
        bad.mkdir(parents=True)
        (bad / "good").write_bytes(b"1")
        for odd in ("READ ERROR", "gone"):
            (bad / odd).symlink_to("/nothing/there")
            for moves in (False, True):
                j = self.send("/dev_hdd0/game/BAD", "/dev_usb000", "copy", moves=moves)
                self.assertEqual((j["status"], "could not read all" in j["message"]), ("failed", True), j)
            j = self.send("/dev_hdd0/game/BAD", str(self.t), "download")
            self.assertEqual(j["status"], "failed", j)
            size = self.ask("GET", f"/consoles/{self.c}/size?path=/dev_hdd0/game/BAD")
            self.assertFalse(size["whole"], size)
            (bad / odd).unlink()
        self.assertEqual((bad / "good").read_bytes(), b"1")

    def test_games_and_discs_with_the_engine(self):
        icon = b"\x89PNG\r\n\x1a\n" + os.urandom(3000)
        disc = pretend_disc.ps3_disc("A Disc Game", "BLES11111", icon)
        (self.hdd("PS3ISO/sub")).mkdir(parents=True)
        (self.hdd("PS3ISO/sub/My Game.iso")).write_bytes(disc)
        (self.hdd("PSXISO")).mkdir()
        (self.hdd("PSXISO/cd.bin")).write_bytes(bytes(9000))
        (self.hdd("PSXISO/cd.cue")).write_text("FILE cd.bin BINARY\n TRACK 01 MODE2/2352\n INDEX 01 00:00:00\n TRACK 02 AUDIO\n INDEX 01 00:02:00\n")
        at = f"/consoles/{self.c}"
        discs = self.ask("GET", f"{at}/discs")
        self.assertEqual([(d["name"], d["system"], d["size"], len(d["files"])) for d in discs], [("cd", "ps1", 9000, 2), ("My Game", "ps3", len(disc), 1)])
        d = discs[1]
        which = urllib.parse.urlencode({"path": d["path"], "size": d["size"], "at": d["modified"]})
        info = self.ask("GET", f"{at}/disc?{which}")
        self.assertEqual((info["system"], info["title"], info["id"], info["encrypted"]), ("ps3", "A Disc Game", "BLES11111", False))
        with urllib.request.urlopen(f"{self.api}{at}/picture?{which}") as r:
            self.assertEqual(r.read(), icon)
        # Loaded and started; what the PS3 says about it; closed.
        self.hdd("tmp/game").mkdir(parents=True, exist_ok=True)
        threading.Timer(1.5, (self.hdd("tmp/game/ICON0.PNG")).touch).start()
        self.assertEqual(self.ask("GET", f"{at}/status")["running"]["state"], "menu")
        self.ask("POST", f"{at}/start", {"path": d["path"]})
        (self.root / "game_plugin").touch()
        status = self.ask("GET", f"{at}/status")
        self.assertEqual((status["running"]["state"], status["disc"]), ("game", {"what": "ps3", "path": d["path"]}))
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.ask("POST", f"{at}/disc", {"path": None})
        self.assertIn("not in its menu", e.exception.read().decode())
        time.sleep(8.1)
        self.assertEqual(self.ask("GET", f"{at}/status")["running"], {"state": "game", "id": "BLUS30000", "title": "A Game in two lines"})
        self.hdd("game/BLUS30000/USRDIR").mkdir(parents=True)
        for busy in ("/dev_hdd0/game/BLUS30000", d["path"]):
            with self.assertRaises(urllib.error.HTTPError) as e:
                self.ask("POST", f"{at}/delete", {"path": busy})
            self.assertIn("Close it first", e.exception.read().decode())
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.ask("POST", f"{at}/close", {"id": "BLES99999"})
        self.assertIn("Another game runs", e.exception.read().decode())
        self.ask("POST", f"{at}/close", {"id": "BLUS30000"})
        # The engine holds it for some seconds more, so that Remote Play does not come too early.
        self.assertEqual(self.ask("GET", f"{at}/status")["running"]["state"], "busy")
        end = time.monotonic() + 15
        while self.ask("GET", f"{at}/status")["running"]["state"] == "busy" and time.monotonic() < end:
            time.sleep(0.2)
        self.assertEqual(self.ask("GET", f"{at}/status")["running"]["state"], "menu")
        self.ask("POST", f"{at}/delete", {"path": "/dev_hdd0/game/BLUS30000"})
        # The menu is not all back yet: the next one waits for it.
        (self.root / "game_plugin").touch()
        threading.Timer(1, (self.root / "game_plugin").unlink).start()
        self.ask("POST", f"{at}/disc", {"path": "/dev_hdd0/PSXISO/cd.bin"})
        self.assertEqual(self.ask("GET", f"{at}/status")["disc"], {"what": "ps1", "path": "/dev_hdd0/PSXISO/cd.bin"})
        self.ask("POST", f"{at}/disc", {"path": None})
        self.assertEqual(self.ask("GET", f"{at}/status")["disc"], {"what": "none", "path": None})
        # In parts for a USB drive; those of a larger one with that name go.
        usb = self.root / "dev_usb000/PS3ISO"
        usb.mkdir()
        for n in (1, 2, 4):
            (usb / f"My Game.iso.{n}").write_bytes(b"old")
        (self.t / "My Game.iso").write_bytes(disc)
        j = self.send(self.t / "My Game.iso", "/dev_usb000/PS3ISO", split=True, verify=True)
        self.assertEqual((j["status"], j["files_total"]), ("done", 1), j)
        self.assertEqual(sorted(p.name for p in usb.iterdir()), ["My Game.iso.0", "My Game.iso.4"])
        self.assertEqual((usb / "My Game.iso.0").read_bytes(), disc)
        self.ask("POST", f"{at}/disc", {"path": "/dev_usb000/PS3ISO/My Game.iso.0"})
        self.ask("POST", f"{at}/disc", {"path": None})
        # What may be tidied up, and nothing else.
        self.hdd("packages/old.pkg").write_bytes(b"12345")
        self.hdd("packages/x.iso.ps3up1-1").write_bytes(b"1")
        self.hdd("packages/keep.txt").write_bytes(b"1")
        self.hdd("vsh/game_pkg/80000009").mkdir(parents=True)
        self.hdd("vsh/game_pkg/80000009/a").write_bytes(b"123")
        self.hdd("vsh/game_pkg/7").mkdir()
        found = {i["name"]: (i["kind"], i["size"]) for i in self.ask("GET", f"{at}/leftovers")}
        self.assertEqual(found, {"old.pkg": ("package", 5), "x.iso.ps3up1-1": ("part", 1), "80000009": ("waiting", 3)})
        for bad in ("/dev_hdd0/packages/keep.txt", "/dev_hdd0/vsh/game_pkg/7", "/dev_hdd0/game"):
            with self.assertRaises(urllib.error.HTTPError) as e:
                self.ask("POST", f"{at}/leftovers", {"paths": [bad]})
            e.exception.close()
        self.ask("POST", f"{at}/leftovers", {"paths": ["/dev_hdd0/packages/old.pkg", "/dev_hdd0/vsh/game_pkg/80000009"]})
        self.assertEqual([i["name"] for i in self.ask("GET", f"{at}/leftovers")], ["x.iso.ps3up1-1"])
        self.assertTrue(self.hdd("packages/keep.txt").exists() and self.hdd("vsh/game_pkg/7").exists())

    def clock(self, zone=None):
        c = self.ask("GET", f"/consoles/{self.c}/status" + ("" if zone is None else f"?zone={zone}"))["clock"]
        near = lambda s: None if s is None else round(s / 60)  # noqa: E731
        return near(c["shown"]), near(c["world"]), c["zone"]

    def refused(self, method, path, body):
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.ask(method, path, body)
        why = e.exception.read().decode()
        e.exception.close()
        return e.exception.code, why

    def test_the_clock(self):
        """The PS3 is eight hours behind UTC."""
        at = f"/consoles/{self.c}/clock"
        self.assertEqual(self.clock(), (None, 0, None))  # nobody said where they are
        self.assertEqual(self.refused("POST", at, {"set": True})[0], 400)
        self.assertEqual(self.refused("POST", at, {"set": True, "zone": 900})[0], 400)
        self.assertEqual(self.clock(-480), (0, 0, 0))
        self.assertEqual(self.clock(60), (-540, 0, -540))
        self.assertEqual(self.clock(), (-540, 0, -540))  # as told before
        # It then shows the time of this place, and its time zone stays as it is.
        self.ask("POST", at, {"set": True, "zone": 60})
        self.assertEqual(self.clock(60), (0, 540, -540))
        self.assertIn("zone=-480 summer=0", self.ask("GET", at)["clock"])
        # Kept right: when neither what it shows nor its own time is right.
        self.ask("POST", at, {"keep": True, "zone": -480})
        self.assertEqual(self.clock(-480), (0, 0, 0))
        self.assertTrue(self.ask("GET", f"/consoles/{self.c}/status")["clock"]["keep"])
        self.ask("POST", at, {"keep": False})
        self.assertFalse(self.ask("GET", f"/consoles/{self.c}/status")["clock"]["keep"])

    def test_what_works_without_a_computer(self):
        at, kept = f"/consoles/{self.c}", self.hdd("tmp/ps3upload/helper.sprx")
        fan = lambda: self.ask("GET", f"{at}/status")["fan"]  # noqa: E731
        self.assertEqual(fan(), {"choice": "auto", "holder": "ps3", "keep": None, "trouble": False})
        self.assertFalse(kept.exists())
        # Not installed, so it cannot start with the PS3: in words that the page has in every language.
        self.assertEqual(json.loads(self.refused("POST", f"{at}/fan", {"choice": "quiet"})[1]),
                         {"error": "PS3Upload cannot start with this PS3, and without that nobody would look after the fan after a restart"})
        app = self.hdd("game/PSUP00001/USRDIR/loader.sprx")
        app.parent.mkdir(parents=True, exist_ok=True)
        app.write_bytes((HERE / "../dist/loader.sprx").read_bytes())
        answer = self.ask("POST", f"{at}/fan", {"choice": "quiet"})
        self.assertTrue(self.ask("GET", f"{at}/status")["starts_with_ps3"])
        self.assertEqual((answer["saved"], answer["fan"]["choice"], answer["fan"]["keep"], answer["fan"]["holder"]), (True, "quiet", 70, "ours"))
        # The loader starts this one with the PS3.
        self.assertEqual(kept.read_bytes(), (HERE / "../dist/helper.sprx").read_bytes())
        self.assertEqual([f.name for f in kept.parent.glob("helper*")], ["helper.sprx"])
        self.ask("POST", f"{at}/clock", {"itself": True, "zone": -420})
        self.assertEqual(self.hdd("tmp/ps3upload/clock.txt").read_text(), "on -60")
        self.assertEqual(self.ask("POST", f"{at}/fan", {"target": None})["fan"]["choice"], "auto")
        self.assertTrue(kept.exists() and self.ask("GET", f"{at}/status")["clock"]["itself"])
        # Summer time ended there: the PS3 hears of it.
        self.ask("GET", f"{at}/status?zone=-480")
        self.assertEqual(self.hdd("tmp/ps3upload/clock.txt").read_text(), "on 0")
        self.ask("POST", f"{at}/clock", {"itself": False})
        self.assertFalse(kept.exists() or self.hdd("tmp/ps3upload/clock.txt").exists())
        self.assertEqual(self.ask("POST", f"{at}/fan", {"target": 65})["fan"]["keep"], 65)
        for bad in ({"choice": "255"}, {"target": 40}, {"choice": "smart"}):
            self.assertEqual(self.refused("POST", f"{at}/fan", bad)[0], 400)

    def test_backups_with_a_clock_that_was_reset(self):
        save = self.hdd("home/00000001/savedata/BLUS30000-S")
        save.mkdir()
        folder = self.t / "backups"
        folder.mkdir()
        at = f"/consoles/{self.c}/saves/auto"

        def back_up(content, when):
            (save / "PARAM.SFO").write_bytes(sfo(content))
            os.utime(save / "PARAM.SFO", (when, when))
            os.utime(save, (1790000000, 1790000000))  # a game that writes into its save leaves the folder as it is
            self.ask("POST", at, {"folder": str(folder)})
            end = time.monotonic() + 20
            while (jobs := self.ask("GET", "/transfers")) and any(j["status"] not in ("done", "failed") for j in jobs):
                self.assertLess(time.monotonic(), end, jobs)
                time.sleep(0.05)
        back_up("first", 1790000000)
        self.assertEqual([(j["status"], j["message"]) for j in self.ask("GET", "/transfers")], [("done", None)] * 2)
        back_up("second", 1104537600)  # 2005
        back_up("third", 1104537700)
        states = sorted(p.parent.parent for p in folder.rglob("PARAM.SFO"))
        self.assertEqual([s.name for s in states][0], "20260921-141320")
        self.assertEqual([next(s.rglob("PARAM.SFO")).read_bytes() for s in states], [sfo(c) for c in ("first", "second", "third")])

    def test_photos_and_a_link(self):
        at = f"/consoles/{self.c}"
        self.hdd("photo/2026/12").mkdir(parents=True)
        self.hdd("video").mkdir()
        picture = b"\xff\xd8\xff" + os.urandom(5000)
        self.hdd("photo/2026/12/a b.JPG").write_bytes(picture)
        self.hdd("photo/note.txt").write_bytes(b"x")
        self.hdd("video/film.mp4").write_bytes(b"x")
        self.assertEqual(sorted((m["name"], m["video"], m["size"]) for m in self.ask("GET", f"{at}/media")), [("a b.JPG", False, 5003), ("film.mp4", True, 1)])
        with urllib.request.urlopen(f"{self.api}{at}/picture?path=/dev_hdd0/photo/2026/12/a%20b.JPG") as r:
            self.assertEqual((r.read(), r.headers["content-type"]), (picture, "image/jpeg"))
        for no in ("/dev_hdd0/photo/note.txt", "/dev_hdd0/packages/a.jpg", "/dev_hdd0/photo/../a.jpg"):
            with self.assertRaises(urllib.error.HTTPError) as e:
                urllib.request.urlopen(f"{self.api}{at}/picture?path={urllib.parse.quote(no)}")
            e.exception.close()
        self.assertIn("home", [p["kind"] for p in self.ask("GET", "/places")])

        class Server(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(200)
                self.send_header("Content-Length", "2000")
                self.end_headers()
                self.wfile.write(b"p" * 2000)

            def log_message(self, *_):
                pass
        web = http.server.HTTPServer(("127.0.0.1", 0), Server)
        self.addCleanup(web.server_close)
        self.addCleanup(web.shutdown)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        self.ask("POST", "/unpack", {"link": f"http://127.0.0.1:{web.server_port}/my%20file.bin"})
        while (work := self.ask("GET", "/unpack"))["state"] == "running":
            time.sleep(0.05)
        self.assertEqual((work["state"], work["name"]), ("done", "my file.bin"), work)
        file = pathlib.Path(work["folder"], "my file.bin")
        self.assertEqual(self.send(file)["status"], "done")
        self.assertEqual(self.hdd("packages/my file.bin").read_bytes(), b"p" * 2000)
        self.ask("DELETE", "/unpack")
        self.assertFalse(file.exists())

    def test_what_is_wrong_and_where(self):
        import urllib.parse
        game = self.hdd("game/TEST00009")
        (game / "USRDIR").mkdir(parents=True)
        (game / "PARAM.SFO").write_bytes(sfo("Broken Game"))

        def check():
            return {f["what"]: f["level"] for f in self.ask("GET", f"/consoles/{self.c}/game/check?path=/dev_hdd0/game/TEST00009")}
        self.assertEqual(check()["program"], "bad")
        (game / "USRDIR/EBOOT.BIN").write_bytes(b"oops" * 100)
        self.assertEqual(check()["damaged"], "bad")
        (game / "USRDIR/EBOOT.BIN").write_bytes(b"SCE\0" + os.urandom(3000000))
        self.assertEqual(check()["starts"], "ok")
        self.hdd("PS3ISO").mkdir(exist_ok=True)
        for part in ("0", "2"):
            self.hdd(f"PS3ISO/big one.iso.{part}").write_bytes(b"x")
        found = self.ask("GET", f"/consoles/{self.c}/game/check?path=" + urllib.parse.quote("/dev_hdd0/PS3ISO/big one.iso.0"))
        self.assertIn({"what": "part", "level": "bad", "detail": "big one.iso.1"}, found)
        hits = self.ask("GET", f"/consoles/{self.c}/find?words=" + urllib.parse.quote("ONE big"))
        self.assertEqual((sorted(h["path"] for h in hits["found"]), hits["whole"]), ([f"/dev_hdd0/PS3ISO/big one.iso.{n}" for n in "02"], True))
        speed = self.ask("POST", f"/consoles/{self.c}/speed")
        self.assertTrue(speed["up"] > 0 and speed["down"] > 0 and speed["answer_ms"] > 0, speed)
        self.assertFalse(self.hdd("tmp/ps3upload/speed.bin").exists())
        self.hdd("tmp/a text.txt").write_bytes(b"hello " * 60000)
        text = self.ask("GET", f"/consoles/{self.c}/text?path=" + urllib.parse.quote("/dev_hdd0/tmp/a text.txt"))
        self.assertEqual((len(text["text"]), text["whole"]), (256 * 1024, False))

    def test_run_a_plugin(self):
        mine = self.t / "mine.sprx"
        mine.write_bytes((HERE / "../dist/play.sprx").read_bytes())
        (self.t / "text.sprx").write_bytes(b"not a plugin" * 50)
        there = self.hdd("tmp/ps3upload/run.sprx")
        for bad in ("text.sprx", "none.sprx", ""):
            with self.assertRaises(urllib.error.HTTPError) as e:
                self.ask("POST", f"/consoles/{self.c}/run", {"path": str(self.t / bad)})
            e.exception.close()
        self.assertFalse(there.exists())
        for _ in range(2):  # the second one takes the first one's place
            self.assertEqual(self.ask("POST", f"/consoles/{self.c}/run", {"path": str(mine)}), {"answer": "slot 6"})
        self.assertEqual(there.read_bytes(), mine.read_bytes())
        self.assertEqual(self.ask("POST", f"/consoles/{self.c}/run", {"path": None}), {"answer": "stopped"})

    def test_a_new_game(self):
        eboot, icon = os.urandom(2500001), os.urandom(3000)
        files = {"USRDIR": None, "PARAM.SFO": sfo("My Game"), "ICON0.PNG": icon, "USRDIR/EBOOT.BIN": eboot, "USRDIR/deep/er/a b": b"x", "USRDIR/none": b""}

        def stop_and_go(id):
            self.ask("POST", f"/transfers/{id}/pause")
            self.assertFalse(self.hdd("game/TEST00001").exists())  # nothing half installed
            if self.until(id, ("paused", "done"))["status"] == "paused":
                self.ask("POST", f"/transfers/{id}/resume")
        j = self.install(package(self.ID, 5, files), stop_and_go)
        self.assertEqual((j["status"], j["dest"]), ("done", "/dev_hdd0/game/TEST00001"), j)
        self.assertIn("\u201cInstall My Game\u201d", j["message"])
        for name, body in files.items():
            if body is not None:
                self.assertEqual(self.hdd(f"game/TEST00001/{name}").read_bytes(), body)
        self.assertFalse(self.hdd(f"tmp/ps3upload/install/{self.ID}").exists())
        self.assertFalse(self.hdd("packages/x.pkg").exists())
        # What makes the PS3 list it: a tiny package that says the same as the big one.
        self.assertEqual(self.tasks(), ["80000002"])
        task = self.hdd("vsh/game_pkg/80000002")
        self.assertEqual(sorted(p.name for p in task.iterdir()), ["ICON_FILE", f"{self.ID}.pkg", "d0.pdb", "d1.pdb", "f0.pdb"])
        self.assertEqual((task / "ICON_FILE").read_bytes(), icon)
        small = task / f"{self.ID}.pkg"
        self.assertLess(small.stat().st_size, 5000)
        self.assertIn('Install "My Game"'.encode(), (task / "d0.pdb").read_bytes())
        self.assertIn(struct.pack(">III", 0xCE, 8, 8) + struct.pack(">Q", small.stat().st_size), (task / "d1.pdb").read_bytes())

    def test_an_update(self):
        self.install(package(self.ID, 5, {"PARAM.SFO": sfo("G"), "USRDIR/a": b"old", "USRDIR/b": b"stays"}))
        j = self.install(package(self.ID, 4, {"PARAM.SFO": sfo("G"), "USRDIR/a": b"new one"}))
        self.assertEqual(j["status"], "done", j)
        self.assertEqual(self.hdd("game/TEST00001/USRDIR/a").read_bytes(), b"new one")
        self.assertEqual(self.hdd("game/TEST00001/USRDIR/b").read_bytes(), b"stays")
        self.assertEqual(self.tasks(), ["80000002", "80000003"])

    def test_an_update_replaces_what_has_the_same_size(self):
        self.install(package(self.ID, 5, {"PARAM.SFO": sfo("G"), "USRDIR/a": b"old"}))
        (self.t / "x.pkg").write_bytes(package(self.ID, 4, {"PARAM.SFO": sfo("G"), "USRDIR/a": b"new"}))
        id = self.ask("POST", "/transfers", {"kind": "upload", "console": self.c, "source": str(self.t / "x.pkg"), "into": "/dev_hdd0/packages", "options": {"install": True, "existing": "skip_same_size"}})["id"]
        self.assertEqual(self.until(id)["status"], "done")
        self.assertEqual(self.hdd("game/TEST00001/USRDIR/a").read_bytes(), b"new")

    def test_a_theme_goes_whole(self):
        raw = package(self.ID, 9, {"theme.p3t": os.urandom(400000)})
        j = self.install(raw)
        self.assertEqual(j["status"], "done", j)
        self.assertEqual((self.hdd(f"vsh/game_pkg/80000002/{self.ID}.pkg")).read_bytes(), raw)
        self.assertTrue(self.hdd("vsh/game_pkg/80000002/d1.pdb").exists())

    def test_cancelled(self):
        def cancel(id):
            time.sleep(0.05)
            self.ask("POST", f"/transfers/{id}/cancel")
        j = self.install(package(self.ID, 5, {"PARAM.SFO": sfo("G"), "USRDIR/a": os.urandom(3000000)}), cancel)
        if j["status"] == "cancelled":
            self.assertFalse(self.hdd(f"tmp/ps3upload/install/{self.ID}").exists())
            self.assertFalse(self.hdd("game/TEST00001").exists())
            self.assertEqual(self.tasks(), [])

    def test_bad_ones(self):
        good = package(self.ID, 5, {"PARAM.SFO": sfo("G"), "USRDIR/a": b"x" * 5000})
        for raw in (b"", b"no package", good[:-40], good[:0x14] + b"\xff\xff\xff\xff" + good[0x18:]):
            j = self.install(raw)
            self.assertEqual(j["status"], "failed", j)
        # Out of its folder: left to the PS3's own installer, never unpacked by us.
        self.install(package(self.ID, 5, {"../../evil": b"x", "PARAM.SFO": sfo("G")}))
        self.assertEqual([p for p in self.root.rglob("evil")], [])

    def test_a_disc_game_folder(self):
        def game_sfo(category):
            values = [("CATEGORY", category), ("TITLE", "My Disc Game"), ("TITLE_ID", "TEST00001"), ("VERSION", "01.02")]
            rows, keys, data = b"", b"", b""
            for key, value in values:
                encoded = value.encode() + b"\0"
                rows += struct.pack("<HBBIII", len(keys), 4, 2, len(encoded), len(encoded), len(data))
                keys += key.encode() + b"\0"
                data += encoded
            keys_at = 20 + len(rows)
            return b"\0PSF\1\1\0\0" + struct.pack("<III", keys_at, keys_at + len(keys), len(values)) + rows + keys + data

        root = self.t / "Game Disc"
        game = root / "PS3_GAME"
        (game / "USRDIR/data").mkdir(parents=True)
        (game / "PARAM.SFO").write_bytes(game_sfo("DG"))
        (game / "ICON0.PNG").write_bytes(b"\x89PNG\r\n\x1a\n" + b"icon")
        eboot = bytearray(0x90 + len(b"fake executable") * 100)
        eboot[:4] = b"SCE\0"
        eboot[8:10] = struct.pack(">H", 0x8000)
        eboot[40:48] = struct.pack(">Q", 0x70)
        eboot[0x70 + 12:0x70 + 16] = struct.pack(">I", 8)
        eboot[0x90:] = b"fake executable" * 100
        eboot = bytes(eboot)
        (game / "USRDIR/EBOOT.BIN").write_bytes(eboot)
        (game / "USRDIR/data/a.bin").write_bytes(b"asset")
        (root / "PS3_UPDATE").mkdir()
        (root / "PS3_UPDATE/PS3UPDAT.PUP").write_bytes(b"firmware")
        (root / "PS3_CONTENT").mkdir()
        (root / "PS3_CONTENT/bonus.mp4").write_bytes(b"video")
        extra = root / "PS3_EXTRA/D001"
        extra.mkdir(parents=True)
        (extra / "PARAM.SFX").write_text('<paramsfo><param key="TITLE">All DLC Pack</param></paramsfo>')
        (extra / "DATA000.PKG").write_bytes(package(self.ID, 4, {"PARAM.SFO": game_sfo("GD")}))

        found = self.ask("POST", "/game-folders/inspect", {"path": str(root)})
        self.assertEqual((found["title_id"], found["files"], found["extras"][0]["kind"], found["eboot_home_ready"]), ("TEST00001", 4, "dlc", True))
        self.assertEqual([x["name"] for x in found["omitted"]], ["PS3_UPDATE", "PS3_CONTENT"])

        self.ask("POST", "/game-folders/package", {"path": str(root), "out_dir": str(self.t)})
        for _ in range(100):
            now = self.ask("GET", "/game-folders/package")
            if now["state"] != "running":
                break
            time.sleep(0.05)
        self.assertEqual(now["state"], "done", now)
        built = now["package"]
        built_path = pathlib.Path(built["path"])
        self.assertTrue(built_path.is_file())
        built_raw = built_path.read_bytes()
        self.assertEqual(len(built_raw), 0x1A0 + int.from_bytes(built_raw[0x28:0x30], "big"))
        self.assertEqual(built_raw[-12:], bytes(12))
        self.assertEqual((built["title_id"], built["bytes"] > 0), ("TEST00001", True))
        self.assertEqual((game / "PARAM.SFO").read_bytes(), game_sfo("DG"))

        order = {"console": self.c, "path": str(root), "extras": ["PS3_EXTRA/D001/DATA000.PKG"], "options": {"verify": True}}
        game_job, extra_job = self.ask("POST", "/game-folders/import", order)
        self.assertEqual(extra_job["message"], "Starts when the game itself is there")
        j = self.until(game_job["id"])
        self.assertEqual((j["status"], j["dest"]), ("done", "/dev_hdd0/game/TEST00001"), j)
        self.assertEqual((self.hdd("game/TEST00001/USRDIR/EBOOT.BIN")).read_bytes(), eboot)
        self.assertEqual((self.hdd("game/TEST00001/USRDIR/data/a.bin")).read_bytes(), b"asset")
        self.assertEqual(self.until(extra_job["id"])["status"], "done")
        # Also after the add-on, whose own PARAM.SFO says that it is data.
        self.assertEqual(self.hdd("game/TEST00001/PARAM.SFO").read_bytes(), game_sfo("HG"))
        self.assertEqual(self.tasks(), ["80000002", "80000003"])
        with self.assertRaises(Exception) as there:
            self.ask("POST", "/game-folders/import", order)
        self.assertIn("409", str(there.exception))
        self.assertTrue((self.hdd("vsh/game_pkg/80000002/ICON_FILE")).read_bytes().startswith(b"\x89PNG"))
        self.assertFalse(self.hdd(f"tmp/ps3upload/install/{self.ID}").exists())

    def test_our_own_package(self):
        built, inside = HERE / "../dist/PS3Upload.pkg", HERE / "../setup/build/pkg"
        if not inside.exists():
            self.skipTest("make -C ps3 first")
        j = self.install(built.read_bytes())  # a retail kind, made by the SDK's own tools
        self.assertEqual((j["status"], j["dest"]), ("done", "/dev_hdd0/game/PSUP00001"), j)
        for f in inside.rglob("*"):
            if f.is_file():
                got = (self.hdd("game/PSUP00001") / f.relative_to(inside)).read_bytes()
                self.assertTrue(got.startswith(f.read_bytes()), f)
                self.assertFalse(got[f.stat().st_size:].strip(b"\0"), f)  # the SDK's packager adds zeros to programs


# Only once each: Installs has the others from its parent.
for name in [n for n in dir(Helper) if n.startswith("test_")]:
    setattr(Installs, name, None)


if __name__ == "__main__":
    sys.exit(unittest.main())
