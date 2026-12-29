#!/usr/bin/env python3
"""PS3Upload's engine against Emutron's pretend PS3, which others wrote from webMAN's source.

    cd engine && cargo build && cd .. && python3 tests/pretend_ps3.py [NAMES]

Needs ../emutron (its old name ../console-testbed works too, or TESTBED). Every scenario has an engine and a PS3 of its own; they run
side by side. Nothing here reaches a real console: everything is on 127.0.0.1.
"""
import concurrent.futures
import json
import os
import pathlib
import random
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, os.environ.get("TESTBED") or next((str(d) for d in (ROOT.parent / "emutron", ROOT.parent / "console-testbed") if d.is_dir()), ""))
from consoles.ps3 import PS3, package  # noqa: E402

ENGINE = os.environ.get("ENGINE", str(ROOT / "engine/target/debug/ps3upload-engine"))
MB = 1 << 20


class Rig:
    def __init__(self, tmp, **settings):
        self.tmp = pathlib.Path(tmp)
        settings = {"silence_s": 4.0, "first_s": 4.0, "install_s": 0.05, "restart_s": 1.0, **settings}
        self.ps3 = PS3(self.tmp / "ps3", **settings)
        self.ps3.switch_on()
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.engine = None
        self.start()
        self.console = self.ask("POST", "/consoles", {"host": "127.0.0.1", "ftp_port": self.ps3.ftp_port, "http_port": self.ps3.web_port})["id"]

    def start(self):
        env = {**os.environ, "PS3UPLOAD_PORT": str(self.port), "PS3UPLOAD_STATE_DIR": str(self.tmp / "state")}
        self.engine = subprocess.Popen([ENGINE], env=env, stdout=subprocess.DEVNULL)
        for _ in range(200):
            try:
                return self.ask("GET", "/version")
            except OSError:
                time.sleep(0.05)
        raise AssertionError("the engine did not start")

    def kill(self):
        self.engine.kill()
        self.engine.wait()

    def close(self):
        self.kill()
        self.ps3.shut_down()

    def ask(self, method, path, body=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}/api{path}", method=method,
                                   data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(r, timeout=30) as a:
                return json.load(a)
        except urllib.error.HTTPError as e:
            raise AssertionError(f"{method} {path}: {e.code} {e.read().decode()}") from None

    def file(self, name, data):
        p = self.tmp / "src" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return p

    def send(self, source, into="/dev_hdd0/packages", **options):
        return self.ask("POST", "/transfers", {"kind": "upload", "console": self.console, "source": str(source), "into": into, "options": options})["id"]

    def job(self, id):
        return next(j for j in self.ask("GET", "/transfers") if j["id"] == id)

    def until(self, id, what, seconds=80):
        end = time.monotonic() + seconds
        while True:
            j = self.job(id)
            if what(j):
                return j
            assert time.monotonic() < end, (j, self.ps3.log_lines[-8:])
            time.sleep(0.03)

    def done(self, id, seconds=80):
        j = self.until(id, lambda j: j["status"] in ("done", "failed", "cancelled"), seconds)
        assert j["status"] == "done", (j, self.ps3.log_lines[-8:])
        return j

    def same(self, source, on_ps3):
        there = self.ps3.path(on_ps3)
        assert there.is_file(), f"{on_ps3} is not there: {self.ps3.log_lines[-8:]}"
        a, b = pathlib.Path(source).read_bytes(), there.read_bytes()
        assert len(a) == len(b), f"{on_ps3}: {len(b)} bytes instead of {len(a)}"
        assert a == b, f"{on_ps3}: other content from byte {next(i for i in range(len(a)) if a[i] != b[i])}"

    def clean(self):
        left = [str(p) for p in self.ps3.folder.rglob("*.ps3up*")]
        assert not left, f"left behind: {left}"

    def commands(self, word):
        return [r for r in self.ps3.requests if word in str(r)]


def folder_install_and_back(rig):
    for i in range(30):
        rig.file(f"app/USRDIR/{i % 3}/f\u00e9 {i}.bin", os.urandom(random.randrange(60000)))
    rig.file("app/empty", b"")
    rig.done(rig.send(rig.tmp / "src/app", "/dev_hdd0/game", verify=True))
    for p in (rig.tmp / "src").rglob("*"):
        if p.is_file():
            rig.same(p, f"/dev_hdd0/game/{p.relative_to(rig.tmp / 'src').as_posix()}")
    out = rig.tmp / "out"
    out.mkdir()
    rig.done(rig.ask("POST", "/transfers", {"kind": "download", "console": rig.console, "source": "/dev_hdd0/game/app", "into": str(out)})["id"])
    for p in (rig.tmp / "src").rglob("*"):
        assert not p.is_file() or p.read_bytes() == (out / p.relative_to(rig.tmp / "src")).read_bytes()
    rig.done(rig.send(rig.file("My App.pkg", package("TEST00001")), install=True))
    time.sleep(0.5)
    assert rig.ps3.path("/dev_hdd0/game/TEST00001").is_dir(), rig.ps3.log_lines[-5:]
    s = rig.ask("GET", f"/consoles/{rig.console}/status")
    assert s["web_commands"] and s["sensors"]["cpu_c"] and s["firmware"] and len(s["volumes"]) == 2, s
    rig.clean()


def replaces(names, open_):
    def run(rig):
        rig.ps3.set.update(rename_replaces=names, rename_open=open_)
        old = rig.ps3.path("/dev_hdd0/packages/a.bin")
        old.write_bytes(b"old")
        a = rig.file("a.bin", os.urandom(12 * MB))
        rig.ps3.when_written(5 * MB, "silent")
        id = rig.send(a)
        while not rig.ps3.said("the plan"):
            time.sleep(0.02)
        assert old.read_bytes() == b"old"
        time.sleep(1)
        rig.ps3.network("open")
        rig.done(id)
        time.sleep(6)  # the old session gives up and deletes by name
        rig.same(a, "/dev_hdd0/packages/a.bin")
        rig.clean()
    return run


def power_cut(ending):
    def run(rig):
        rig.ps3.set.update(lost_writes=ending, flush_bytes=8 * MB)
        a, b = rig.file("s/a.bin", os.urandom(3 * MB)), rig.file("s/b.bin", os.urandom(40 * MB))
        rig.ps3.when_written(30 * MB, "power_cut", "b.bin")
        id = rig.send(rig.tmp / "src/s")
        rig.until(id, lambda j: rig.ps3.power == "off")
        time.sleep(3)
        rig.ps3.switch_on()
        rig.done(id)
        rig.same(a, "/dev_hdd0/packages/s/a.bin")
        rig.same(b, "/dev_hdd0/packages/s/b.bin")
        rig.clean()
    return run


def engine_killed_at_random(rig):
    files = [rig.file(f"s/{i}", os.urandom(n)) for i, n in enumerate([0, 9, 70000, 4 * MB, 11 * MB, 500000, 6 * MB])]
    rig.ps3.slow = 12 * MB
    id = rig.send(rig.tmp / "src/s")
    for _ in range(25):
        time.sleep(random.random() * 0.4)
        rig.kill()
        rig.start()
        if rig.job(id)["status"] == "paused":
            rig.ask("POST", f"/transfers/{id}/resume")
    rig.ps3.slow = 0
    rig.done(id)
    time.sleep(5)
    for f in files:
        rig.same(f, f"/dev_hdd0/packages/s/{f.name}")
    rig.clean()


def network_breaks_again_and_again(rig):
    a = rig.file("a.bin", os.urandom(30 * MB))
    for _ in range(4):
        rig.ps3.when_written(random.randrange(3 * MB, 8 * MB), "reset")
    id = rig.send(a)
    rig.done(id)
    time.sleep(1)
    rig.same(a, "/dev_hdd0/packages/a.bin")
    rig.clean()


def full_drive(rig):
    a = rig.file("a.bin", os.urandom(6 * MB))
    rig.ps3.fill_drive("dev_hdd0", 2 * MB)
    j = rig.until(rig.send(a), lambda j: j["status"] == "failed")
    assert "Not enough space" in j["message"], j
    # It fills up while it is written to.
    rig.ps3.fill_drive("dev_hdd0", 100 * MB)
    rig.ps3.slow = 6 * MB
    id = rig.send(a)
    rig.until(id, lambda j: j["bytes_done"] > MB)
    rig.ps3.fill_drive("dev_hdd0", MB)
    j = rig.until(id, lambda j: j["status"] == "failed")
    assert "full" in j["message"], j
    rig.ps3.fill_drive("dev_hdd0", 100 * MB)
    rig.ps3.slow = 0
    rig.ask("POST", f"/transfers/{id}/resume")
    rig.done(id)
    rig.same(a, "/dev_hdd0/packages/a.bin")
    rig.clean()


def pause_and_cancel(rig):
    a = rig.file("a.bin", os.urandom(20 * MB))
    rig.ps3.slow = 6 * MB
    id = rig.send(a)
    rig.until(id, lambda j: j["bytes_done"] > 4 * MB)
    rig.ask("POST", f"/transfers/{id}/pause")
    held = rig.until(id, lambda j: j["status"] == "paused")["bytes_done"]
    part = next(rig.ps3.folder.rglob("*.ps3up*"))
    size = part.stat().st_size
    time.sleep(1)
    assert part.stat().st_size == size == held, (part.stat().st_size, size, held)
    rig.ask("POST", f"/transfers/{id}/resume")
    rig.until(id, lambda j: j["bytes_done"] > 8 * MB)
    rig.ask("POST", f"/transfers/{id}/cancel")
    rig.until(id, lambda j: j["status"] == "cancelled")
    rig.clean()
    assert not rig.ps3.path("/dev_hdd0/packages/a.bin").exists()


def install_refused_in_a_game(rig):
    rig.ps3.game = "BLUS00001"
    p = rig.file("a.pkg", package())
    id = rig.send(p, install=True)
    j = rig.until(id, lambda j: j["status"] == "failed")
    assert "XMB" in j["message"], j
    rig.ps3.game = ""
    rig.ask("POST", f"/transfers/{id}/resume")
    rig.done(id)
    assert len(rig.commands("STOR")) == 1, rig.commands("STOR")


SCENARIOS = {
    "folder, install, and back": folder_install_and_back,
    "late delete": replaces(False, True),
    "late delete, rename replaces": replaces(True, True),
    "late delete, open files keep their names": replaces(False, False),
    "late delete, both": replaces(True, False),
    "power cut, the end is zeros": power_cut("zeros"),
    "power cut, the end is missing": power_cut("short"),
    "engine killed at random": engine_killed_at_random,
    "network breaks again and again": network_breaks_again_and_again,
    "full drive": full_drive,
    "pause and cancel": pause_and_cancel,
    "install refused in a game": install_refused_in_a_game,
}


def run(name):
    began = time.monotonic()
    with tempfile.TemporaryDirectory() as tmp:
        rig = None
        try:
            rig = Rig(tmp)
            SCENARIOS[name](rig)
            error = None
        except Exception:
            error = traceback.format_exc(limit=-2)
        finally:
            if rig:
                rig.close()
    return name, time.monotonic() - began, error


def main():
    names = sys.argv[1:] or list(SCENARIOS)
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        bad = 0
        for name, seconds, error in pool.map(run, names):
            print(f"{'FAILED' if error else 'ok    '} {name} ({seconds:.0f} s)")
            if error:
                bad += 1
                print("    " + error[-1500:].replace("\n", "\n    "))
    print(f"{len(names) - bad} of {len(names)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
