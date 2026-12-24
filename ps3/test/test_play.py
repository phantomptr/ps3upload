#!/usr/bin/env python3
"""The play plugin's source on this computer: python3 ps3/test/test_play.py (needs only a C compiler).

With engine/ built (cargo build) also the whole way from the page to the plugin, with a pretend Remote Play."""
import base64
import json
import os
import pathlib
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent


def settings(devices, ends=True):
    """A PS3's settings file: {name: (type, value)}. `ends`: whether a zero follows a value or not (the notes
    on this format do not agree)."""
    names, values = bytearray(bytes.fromhex("bcadadbc0000009000000002bcadadbc")), bytearray()
    for name, (kind, value) in devices.items():
        at = len(names) - 0x10
        names += b"\x25\xa0" + len(name).to_bytes(2, "big") + b"\0" + name.encode() + b"\0"
        if value is not None:
            values += b"\x12\x34" + at.to_bytes(2, "big") + b"\0\0" + len(value).to_bytes(2, "big") + bytes([kind]) + value + b"\0" * ends
    names += b"\xaa\xbb\xcc\xdd\xee"
    values += b"\xaa\xbb\xcc\xdd\xee"
    return bytes(names.ljust(0x10000, b"\0") + values.ljust(0x10000, b"\0"))


MAC, ID, KEY = b"\2\0\0\1\2\3", bytes(range(16)), bytes(range(100, 116))


def device(slot, kind):
    base = f"/setting/premo/psp0{slot}/"
    return {base + "nickname": (2, b"PSP\0"), base + "macAddress": (2, MAC), base + "id": (2, ID), base + "keyType": (1, bytes([0, 0, 0, kind])),
            base + "key": (2, KEY)}


class Play(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        subprocess.run([os.environ.get("CC", "cc"), "-g", "-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined", f"-I{HERE}/shim", f"-I{HERE}/../common",
                        str(HERE / "../play/source/main.c"), str(HERE / "play_host.c"), "-o", f"{t.name}/play", "-lpthread"], check=True)
        self.etc = pathlib.Path(t.name) / "dev_flash2/etc"
        self.etc.mkdir(parents=True)
        self.p = subprocess.Popen([f"{t.name}/play"], env={**os.environ, "FAKE_ROOT": t.name}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.port = int(self.p.stdout.readline().split()[1])

        def stop():
            _, err = self.p.communicate(timeout=10)
            self.assertEqual(self.p.returncode, 0, err)
        self.addCleanup(stop)

    def connect(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        f = s.makefile("r")
        self.assertEqual(f.readline(), "PS3Upload play 0.0.1\n")
        return s, f

    def said(self):
        return self.p.stdout.readline().strip()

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

    def test_paired_devices_are_only_read(self):
        s, f = self.connect()
        s.sendall(b"PREMO\nwhat\n")
        line = f.readline().split()
        self.assertEqual(line[0], "PREMO")
        self.assertEqual(bytes.fromhex(line[1]), bytes(i * 7 & 255 for i in range(0x4B8)))
        self.assertEqual(f.readline(), "ERROR what?\n")
        f.close()
        s.close()

    def test_paired_devices(self):
        s, f = self.connect()

        def ask():
            s.sendall(b"PAIRED\n")
            lines = [f.readline().split()]
            while lines[-1][0] not in ("END", "ERROR"):
                lines.append(f.readline().split())
            return lines
        self.assertEqual(ask()[0][0], "ERROR")  # no such file
        many = {f"/setting/user/{i:08}/npaccount/password": (2, b"a secret\0") for i in range(900)}
        nobody = {name: (kind, None) for name, (kind, _) in device(2, 0).items()}
        for ends in (True, False):
            for before in ({}, many):
                (self.etc / "xRegistry.sys").write_bytes(settings({**before, **device(1, 0), **nobody, **device(8, 3)}, ends))
                known = [MAC.hex(), ID.hex(), KEY.hex()]
                self.assertEqual(ask(), [["DEVICE", "1", "0", *known], ["DEVICE", "8", "3", *known], ["END"]])
        (self.etc / "xRegistry.sys").write_bytes(settings(many))
        self.assertEqual(ask(), [["END"]])
        (self.etc / "xRegistry.sys").write_bytes(b"/setting/premo/psp0")
        self.assertEqual(ask(), [["END"]])
        f.close()
        s.close()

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
        self.s.sendall(bytes([0x82, 0x80 | len(data)]) + bytes(4) + data)

    def next(self):
        head = self.f.read(2)
        n = head[1]
        if n == 126:
            n = struct.unpack(">H", self.f.read(2))[0]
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
        # Four ports in a row: helper, (loader's name), plugin, Remote Play.
        while True:
            with socket.create_server(("127.0.0.1", 0)) as s:
                self.helper = s.getsockname()[1]
            try:
                for n in range(4):
                    socket.create_server(("127.0.0.1", self.helper + n)).close()
                break
            except (OSError, OverflowError):
                pass
        self.lines = []
        helper = self.run_here("helper", {"FAKE_PS3": str(self.root / "ps3"), "FAKE_PORT": str(self.helper)})
        self.assertEqual(helper.stdout.readline(), f"port {self.helper}\n")

        def watch():
            for line in helper.stderr:
                self.lines.append(line.split())
                if line.startswith("LOAD "):  # the PS3 starts the plugin
                    self.play = self.run_here("play", {"FAKE_ROOT": str(self.root / "ps3"), "FAKE_PORT": str(self.helper + 2)})
        threading.Thread(target=watch, daemon=True).start()
        self.port = self.helper
        while self.port in range(self.helper, self.helper + 4):  # those four are taken
            with socket.create_server(("127.0.0.1", 0)) as s:
                self.port = s.getsockname()[1]
        p = subprocess.Popen([engine], env={**os.environ, "PS3UPLOAD_PORT": str(self.port), "PS3UPLOAD_STATE_DIR": str(self.root / "state")}, stdout=subprocess.DEVNULL)
        self.addCleanup(lambda: (p.kill(), p.wait()))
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

    def page(self, picture):
        p = Page(self.port, f"/api/consoles/{self.id}/play?picture={'true' if picture else 'false'}")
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

    def test_picture(self):
        (self.root / "ps3/dev_flash2/etc/xRegistry.sys").write_bytes(settings(device(1, 0)))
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
