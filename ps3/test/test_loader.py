#!/usr/bin/env python3
"""The loader's source on this computer: python3 ps3/test/test_loader.py (needs only a C compiler)."""
import os
import pathlib
import socket
import struct
import subprocess
import tempfile
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent


def sprx(size=20000, tail=b"end.", elf_type=0xFFA4):
    """What the headers of a signed, padded plugin look like."""
    b = bytearray(os.urandom(size))
    b[:16] = b"SCE\0" + struct.pack(">IHHI", 2, 1, 1, 0x240)
    b[16:32] = struct.pack(">QQ", 0x580, size - 0x580)
    b[0x30:0x38] = struct.pack(">Q", 0x90)
    b[0x90:0x94] = b"\x7fELF"
    b[0xA0:0xA2] = struct.pack(">H", elf_type)
    b[-4:] = tail
    return bytes(b)


def cut_off(port):
    """Connects and cuts it off at once, like a port check: the PS3's accept then fails."""
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    s.close()


class Loader(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        cls.exe = f"{cls.dir.name}/loader"
        subprocess.run([os.environ.get("CC", "cc"), "-g", "-Wall", "-Wextra", "-Werror", "-DGOOD_AFTER_MS=1500", "-DKEPT_AFTER_MS=500", "-fsanitize=address,undefined", f"-I{HERE}/shim",
                        f"-I{HERE}/../common", str(HERE / "../loader/source/main.c"), str(HERE / "loader_host.c"), "-o", cls.exe, "-lpthread"], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.dir.cleanup()

    def start(self, *taken, prepare=None, serves=True, env={}):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.hdd = pathlib.Path(t.name) / "dev_hdd0"
        (self.hdd / "tmp/ps3upload").mkdir(parents=True)
        if prepare:
            prepare(self.hdd)
        p = subprocess.Popen([self.exe, *map(str, taken)], env={**os.environ, "FAKE_PS3": t.name, **env}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.port = self.name_port = None
        if serves:
            self.port, self.name_port = (int(p.stdout.readline().split()[1]) for _ in range(2))

        def stop():
            if p.returncode is None:
                self.out, self.tv = p.communicate(timeout=10)
                self.assertEqual(p.returncode, 0, self.tv)
        self.addCleanup(stop)
        self.stop = stop

    def send(self, data, pieces=None, cut=False):
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as s:
            for i in range(0, len(data), pieces or len(data) or 1):
                s.sendall(data[i:i + (pieces or len(data))])
                if pieces:
                    time.sleep(0.002)
            if cut:
                s.shutdown(socket.SHUT_WR)
            answer = b""
            while b := s.recv(200):
                answer += b
            return answer.decode()

    def payload(self):
        return self.hdd / "tmp/ps3upload/payload.sprx"

    def test_starts_and_replaces(self):
        self.start(1, 6)
        a, b = sprx(), sprx(300000)
        self.assertEqual(self.send(a), "OK slot 5\n")
        self.assertEqual(self.payload().read_bytes(), a)
        self.assertEqual(self.send(b, pieces=7000), "OK slot 5\n")  # the first one was stopped
        self.assertEqual(self.payload().read_bytes(), b)
        self.assertEqual(self.send(a[:600], pieces=100, cut=True), "ERROR the connection ended before the file did\n")
        self.assertEqual(self.send(b"", cut=True), "ERROR this is not a signed PS3 file (.sprx)\n")  # somebody only knocked
        self.assertEqual(self.payload().read_bytes(), b)  # what runs goes on, and keeps its file
        self.assertFalse(self.payload().with_name("payload.sprx.new").exists())
        log = (self.hdd / "tmp/ps3upload/loader.log").read_text()
        self.assertEqual(log.count("stopped the plugin"), 1)
        self.assertEqual(self.send(a, pieces=333), "OK slot 5\n")

    def test_more_than_the_file_is_not_written(self):
        self.start()
        a = sprx()
        self.send(a + b"extra")
        self.assertEqual(self.payload().read_bytes(), a)

    def test_refuses(self):
        self.start()
        for data, why in ((b"", "signed"), (b"GET / HTTP/1.1\r\n\r\n", "signed"), (os.urandom(5000), "signed"), (sprx(elf_type=2), "program (SELF)"),
                          (sprx()[:0x18] + b"\xff" * 8 + sprx()[0x20:], "too large"), (sprx()[:0x30] + b"\xff" * 8 + sprx()[0x38:], "signed")):
            answer = self.send(data, cut=True)
            self.assertIn(why, answer)
            self.assertTrue(answer.startswith("ERROR "))
            self.assertFalse(self.payload().exists())

    def test_what_the_ps3_says(self):
        self.start()
        self.assertIn("0x80010009", self.send(sprx(tail=b"BAD!")))
        self.assertEqual(self.send(sprx(tail=b"STAY")), "OK slot 6\n")
        kept = self.payload().read_bytes()
        self.assertIn("does not stop", self.send(sprx(3000000)))
        self.assertEqual(self.payload().read_bytes(), kept)  # what runs keeps its file

    def test_says_who_it_is(self):
        self.start()
        with socket.create_connection(("127.0.0.1", self.name_port), timeout=10) as s:
            self.assertEqual(s.recv(100), b"PS3Upload loader 0.0.10\n")
        self.assertFalse(self.payload().exists())

    def test_one_that_hangs_up_turns_nobody_away(self):
        self.start(env={"FAKE_SLOW_ACCEPT": "1"})
        for _ in range(3):
            cut_off(self.name_port)
            time.sleep(0.15)
            with socket.create_connection(("127.0.0.1", self.name_port), timeout=10) as s:
                self.assertEqual(s.recv(100), b"PS3Upload loader 0.0.10\n")

    OURS = "/dev_hdd0/game/PSUP00001/USRDIR/loader.sprx"

    def test_which_file_runs(self):
        """The app leaves a running loader alone when it is the file that is there (common/same.h)."""
        def prepare(hdd):
            (hdd / "game/PSUP00001/USRDIR").mkdir(parents=True)
            (hdd / "game/PSUP00001/USRDIR/loader.sprx").write_bytes(b"x" * 1234)
            os.utime(hdd / "game/PSUP00001/USRDIR/loader.sprx", (1_700_000_000, 1_700_000_000))
        self.start(prepare=prepare)
        running = self.hdd / "tmp/ps3upload/running"
        self.assertEqual(struct.unpack("=QQ", running.read_bytes()), (1234, 1_700_000_000))
        (self.hdd / "tmp/ps3upload/again").touch()  # opened again: it says once more that it is ready
        time.sleep(1.5)
        self.assertFalse((self.hdd / "tmp/ps3upload/again").exists())
        self.stop()
        self.assertEqual(self.tv.count("PS3Upload is ready"), 2, self.tv)
        self.assertFalse(running.exists())

    MARK, OFF = "tmp/ps3upload/starting", "tmp/ps3upload/turned-off"

    def bad_start(self, prepare):
        """Nothing runs again that may have gone wrong: no port opens, nothing is said on the TV."""
        def crashed(hdd):
            (hdd / self.MARK).touch()
            prepare(hdd)
        self.start(prepare=crashed, serves=False)
        time.sleep(0.5)
        self.stop()
        self.assertEqual((self.out, self.tv), ("", ""))
        self.assertTrue((self.hdd / self.OFF).exists())
        self.assertFalse((self.hdd / self.MARK).exists())

    def test_a_bad_start_ends_starting_at_boot(self):
        others = "/dev_hdd0/plugins/a.sprx\r\n%s/dev_hdd0/plugins/b.sprx"
        self.bad_start(lambda hdd: (hdd / "boot_plugins.txt").write_text(others % (self.OURS + "\n"), newline=""))
        self.assertEqual((self.hdd / "boot_plugins.txt").read_bytes().decode(), others % "")  # other people's lines stay

    def test_a_bad_start_and_a_list_that_cannot_be_written(self):
        def full(hdd):
            (hdd / "boot_plugins.txt").write_text("/dev_hdd0/a.sprx\n" + self.OURS)
            (hdd / "boot_plugins.txt.new").mkdir()  # as on a full drive
        self.bad_start(full)
        self.assertFalse((self.hdd / "boot_plugins.txt").exists())
        self.assertIn("a.sprx", (self.hdd / "boot_plugins.txt.old").read_text())

    def test_a_restart_left_the_fan_at_its_last_speed(self):
        """Given back before anything else, also when this start ends right here; and only when it was ours."""
        def ours(hdd):
            (hdd / "tmp/ps3upload/fan.txt").write_text("balanced")

        def ours_and_crashed(hdd):
            ours(hdd)
            (hdd / self.MARK).touch()
            (hdd / "boot_plugins.txt").write_text(self.OURS + "\n")
        for prepare, env, fan in ((ours, {"FAKE_FAN": "1"}, 1), (ours, {}, 0), (None, {"FAKE_FAN": "1"}, 0), (ours_and_crashed, {"FAKE_FAN": "1"}, 1)):
            self.start(prepare=prepare, serves=False, env={"FAKE_NO_XMB": "1", **env})
            time.sleep(0.4)
            self.stop()
            self.assertEqual(self.tv.count("FAN 1\n"), fan, (env, self.tv))
        # The menu is there: PS3Upload was opened on a PS3 that runs, and our helper may look after the fan.
        self.start(prepare=ours, env={"FAKE_FAN": "1"})
        time.sleep(0.4)
        self.stop()
        self.assertNotIn("FAN", self.tv)

    def test_the_next_one_tells(self):
        self.start(prepare=lambda hdd: (hdd / self.OFF).touch())
        time.sleep(0.6)
        self.stop()
        self.assertIn("went wrong", self.tv)
        self.assertFalse((self.hdd / self.OFF).exists())

    def test_the_power_went_between_the_renames(self):
        def cut(hdd):
            (hdd / self.MARK).touch()
            (hdd / "boot_plugins.txt.new").write_text(f"/dev_hdd0/a.sprx\n{self.OURS}\n")
            (hdd / "boot_plugins.txt.old").write_text("/dev_hdd0/a.sprx\n")
        self.start(prepare=cut, serves=False)
        time.sleep(0.5)
        self.stop()
        self.assertEqual((self.hdd / "boot_plugins.txt").read_text(), "/dev_hdd0/a.sprx\n")

    def test_a_restart_soon_after_an_update(self):
        """The menu was there when it started: that was no start of the PS3, and a restart right after says nothing bad."""
        self.start(prepare=lambda hdd: (hdd / "boot_plugins.txt").write_text(self.OURS + "\n"))
        self.assertFalse((self.hdd / self.MARK).exists())

    def test_when_a_start_is_good(self):
        self.start(env={"FAKE_BOOT": "1"})
        self.assertTrue((self.hdd / self.MARK).exists())
        time.sleep(2.5)
        self.assertFalse((self.hdd / self.MARK).exists())

    def test_a_game_started_soon(self):
        """Somebody plays within the first two minutes, and turns the PS3 off from there: that start was good."""
        self.start(env={"FAKE_GAME": "1"})
        time.sleep(2.5)
        self.assertFalse((self.hdd / self.MARK).exists())

    def test_an_xmb_that_never_comes(self):
        self.start(env={"FAKE_NO_XMB": "1"})  # it can be reached all the same
        time.sleep(2.5)
        self.assertTrue((self.hdd / self.MARK).exists())
        self.stop()
        self.assertEqual(self.tv, "")

    def test_a_good_start_changes_nothing(self):
        self.start(prepare=lambda hdd: (hdd / "boot_plugins.txt").write_text(self.OURS))
        self.assertEqual((self.hdd / "boot_plugins.txt").read_text(), self.OURS)

    def test_no_slot(self):
        self.start(1, 2, 3, 4, 5, 6)
        self.assertIn("all six", self.send(sprx()))

    def test_with_the_engine(self):
        """The real sender and a real plugin, when both are built."""
        engine, plugin = HERE / "../../engine/target/debug/ps3upload-engine", HERE / "../payload-hello/payload-hello.sprx"
        if not engine.exists() or not plugin.exists():
            self.skipTest("cargo build in engine/ and make in ps3/payload-hello first")
        self.start()
        r = subprocess.run([engine, "send", f"127.0.0.1:{self.port}", plugin], capture_output=True, text=True)
        self.assertEqual((r.returncode, r.stdout), (0, "It runs on the PS3 (slot 6)\n"), r.stderr)
        self.assertEqual(self.payload().read_bytes(), plugin.read_bytes())

    def test_log(self):
        self.start()
        self.send(sprx())
        log = (self.hdd / "tmp/ps3upload/loader.log").read_text()
        for line in ("started", "waiting on port", "starting a plugin", "OK slot 6"):
            self.assertIn(line, log)


    def kept(self, data, *taken):
        self.start(*taken, prepare=lambda hdd: (hdd / "tmp/ps3upload/helper.sprx").write_bytes(data))
        end = time.monotonic() + 3
        log = self.hdd / "tmp/ps3upload/loader.log"
        while "kept helper" not in log.read_text() and time.monotonic() < end:
            time.sleep(0.05)
        time.sleep(0.2)
        return log.read_text().splitlines()

    def test_starts_the_helper_that_is_kept(self):
        data = sprx(50000)
        self.assertEqual(self.kept(data)[-2:], ["starting the kept helper", "it runs"])
        self.assertEqual((self.hdd / "tmp/ps3upload/payload.sprx").read_bytes(), data)
        # A newer one from the computer takes its place, as always.
        new = sprx(30000)
        self.assertEqual(self.send(new), "OK slot 6\n")
        self.assertIn("stopped the plugin sent before", (self.hdd / "tmp/ps3upload/loader.log").read_text())
        self.assertEqual((self.hdd / "tmp/ps3upload/payload.sprx").read_bytes(), new)

    def test_a_kept_helper_that_is_not_whole_is_not_started(self):
        self.assertEqual(self.kept(sprx(50000)[:40000])[-1:], ["the kept helper is not whole"])
        self.assertFalse((self.hdd / "tmp/ps3upload/payload.sprx").exists())

    def test_one_that_was_sent_is_left_alone(self):
        self.start(prepare=lambda hdd: (hdd / "tmp/ps3upload/helper.sprx").write_bytes(sprx(50000)))
        self.assertEqual(self.send(sprx(20000)), "OK slot 6\n")
        time.sleep(1.5)
        self.assertNotIn("kept", (self.hdd / "tmp/ps3upload/loader.log").read_text())


if __name__ == "__main__":
    unittest.main()
