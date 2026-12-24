#!/usr/bin/env python3
"""The helper's source on this computer: python3 ps3/test/test_helper.py (needs only a C compiler).

With engine/ built (cargo build) it also runs PS3Upload's own engine against it."""
import ftplib
import os
import pathlib
import random
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent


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

    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = pathlib.Path(t.name)
        for d in ("dev_hdd0/game", "dev_hdd0/packages", "dev_hdd0/mms/db", "dev_hdd0/home/00000001/savedata/S", "dev_usb000", "dev_flash/vsh"):
            (self.root / d).mkdir(parents=True)
        self.p = subprocess.Popen([self.exe], env={**os.environ, "FAKE_PS3": t.name}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.port = int(self.p.stdout.readline().split()[1])
        self.err = []
        self.reader = threading.Thread(target=lambda: self.err.extend(self.p.stderr))
        self.reader.start()

        def stop():
            self.p.stdin.close()
            code = self.p.wait(15)
            self.reader.join()
            self.p.stdout.close()
            self.p.stderr.close()
            self.assertEqual(code, 0, "".join(self.err))
        self.addCleanup(stop)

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
                        "RMD /dev_hdd0/home/00000001/savedata", "RMD /dev_hdd0/packages/../game", "RNFR /dev_hdd0/game", "MKD /dev_usb000", "RMD /dev_usb000", "MKD /dev_hdd0", "MKD /x/y"):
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
        self.assertEqual(f.getwelcome(), "220 PS3Upload helper 0.0.1")
        self.assertEqual(f.sendcmd("XINFO"), "211 cpu=61 rsx=57 fan=38 mode=0")
        f.sendcmd("XNOTE Hello there")
        f.sendcmd("XPOWER restart")
        time.sleep(0.2)
        self.assertEqual(self.err, ["TV: Hello there\n", "POWER 0x8201\n"])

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
                self.assertEqual((status["helper"], status["sensors"]["cpu_c"], status["sensors"]["fan_percent"]), ("0.0.1", 61, 38))
                self.assertEqual(sorted(v["path"] for v in status["volumes"]), ["/dev_hdd0", "/dev_usb000"])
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
        p = subprocess.Popen([engine], env={**os.environ, "PS3UPLOAD_PORT": str(ports[1]), "PS3UPLOAD_STATE_DIR": t.name}, stdout=subprocess.DEVNULL)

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
        self.assertEqual(ask("GET", f"/consoles/{c}/status")["helper"], "0.0.1")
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
        self.assertEqual(ask("GET", f"/consoles/{c}/status")["helper"], "0.0.1")
        self.assertEqual(got, [plugin])
        self.assertEqual(in_app.read_bytes(), (HERE / "../dist/loader.sprx").read_bytes())
        self.assertEqual([f.name for f in in_app.parent.iterdir()], ["loader.sprx"])
        self.assertEqual(ask("GET", f"/consoles/{c}/status")["helper"], "0.0.1")
        self.assertEqual(len(got), 1)


if __name__ == "__main__":
    sys.exit(unittest.main())
