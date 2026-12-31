#!/usr/bin/env python3
"""From the source to a tried PS3, with nobody in between.

    scripts/auto.py check           every test there is on this computer, side by side, and what failed (3 to 5 minutes)
    scripts/auto.py mac             builds the Mac app and puts it into /Applications (while it is closed; waits with --wait)
    scripts/auto.py ps3             tries the PS3 in the network, with files of its own only (3 minutes)
    scripts/auto.py all             one after the other; stops at the first that fails

`ps3` tries only what the PS3 has already. When this build has newer programs for the PS3, it stops: a first run of those needs
somebody near it, who says so with --renew.

`ps3` needs nobody at the PS3: it starts no game, restarts nothing, reads no video memory and changes no setting. It does nothing
while a game runs, somebody plays, something is sent, or the PS3 is warm. What it measured goes into output/ps3-history.jsonl, and
it says when something got clearly slower than the last times.
"""
import argparse
import hashlib
import json
import os
import pathlib
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "ps3/test")]
APP = pathlib.Path("/Applications/PS3Upload.app")
HISTORY = ROOT / "output/ps3-history.jsonl"
LOGS = ROOT / "output/auto"
TOO_WARM = 76
SDK = {"PS3DEV": "/opt/ps3dev", "PSL1GHT": "/opt/ps3dev"}


def told(text):
    print(f"{time.strftime('%H:%M:%S')} {text}", flush=True)


# ---- on this computer

# Side by side; the steps of one line follow each other (they want the same port, or the build of the one before).
LINES = {
    "engine": [("format", "cd engine && cargo fmt --check"), ("clippy", "cd engine && cargo clippy -q --all-targets -- -D warnings"), ("tests", "cd engine && cargo test -q"),
               ("build", "cd engine && cargo build -q")],
    "page": [("types and build", "cd client && npm run build"), ("tests", "cd client && npx vitest run")],
    "scripts": [("tests", "make test-scripts")],
    "ps3": [("build", "test ! -d /opt/ps3dev || make -C ps3")],
}
# With the engine, the page and the PS3's programs as they are now.
AFTER = {
    "pretend": [("menu", "python3 tests/pretend_menu.py"), ("transfers", "python3 tests/pretend_ps3.py"), ("first test", "python3 tests/pretend_first_test.py")],
    "loader": [("tests", "python3 ps3/test/test_loader.py")],
    "helper": [("tests", "python3 ps3/test/test_helper.py Helper")],
    "installs": [("tests", "python3 ps3/test/test_helper.py Installs")],
    "layout": [("German, Russian, Arabic", "python3 tests/layout.py de,ru,ar")],
    "layout 2": [("French, Japanese", "python3 tests/layout.py fr,ja")],
    "browser": [("pages", "node tests/pages.cjs"), ("controls", "node tests/controls.cjs"), ("the picture", "node tests/stage.cjs"), ("a phone as controller", "node tests/phone.cjs")],
}
# These measure how fast something is: nothing beside them.
ALONE = {"play": [("tests", "python3 ps3/test/test_play.py"), ("pretend", "python3 tests/pretend_play.py")]}


def run_lines(lines):
    failed = []

    def line(name, steps):
        for what, command in steps:
            log = LOGS / f"{name}-{what}.log".replace(" ", "-")
            began = time.monotonic()
            env = {**os.environ, **SDK, "NODE_PATH": str(ROOT.parent / "ps5upload/client/node_modules"), "PATH": f"{os.environ['PATH']}:/opt/ps3dev/bin:/opt/ps3dev/ppu/bin"}
            with log.open("w") as f:
                code = subprocess.run(command, shell=True, cwd=ROOT, env=env, stdout=f, stderr=subprocess.STDOUT).returncode
            told(f"{'ok    ' if code == 0 else 'FAILED'} {name}: {what} ({time.monotonic() - began:.0f} s)")
            if code:
                failed.append((name, what, log))
                return

    LOGS.mkdir(parents=True, exist_ok=True)
    # So many at once: more only makes each of them slower, and tests that wait for something fail.
    few = threading.Semaphore(6)

    def in_turn(name, steps):
        with few:
            line(name, steps)

    threads = [threading.Thread(target=in_turn, args=one) for one in lines.items()]
    [t.start() for t in threads]
    [t.join() for t in threads]
    for name, what, log in failed:
        print(f"\n---- {name}: {what} ({log})")
        print("\n".join(log.read_text(errors="replace").splitlines()[-25:]))
    return not failed


def check(_):
    bed = next((d for d in (ROOT.parent / "emutron", ROOT.parent / "console-testbed") if d.is_dir()), ROOT.parent / "emutron")
    if bed.is_dir():
        subprocess.run(["git", "pull", "-q", "--ff-only"], cwd=bed, stderr=subprocess.DEVNULL)
    return run_lines(LINES) and run_lines(AFTER) and run_lines(ALONE)


def runs():
    return subprocess.run(["pgrep", "-f", f"{APP}/Contents/MacOS"], stdout=subprocess.DEVNULL).returncode == 0


def mac(a):
    if sys.platform != "darwin":
        told("no     this is not a Mac")
        return True
    if not a.built and not run_lines({"app": [("build", "cd client && npx tauri build --bundles app,dmg")]}):
        return False
    bundle = ROOT / "client/src-tauri/target/release/bundle"
    new = bundle / "macos/PS3Upload.app"
    if runs():
        told("PS3Upload is open. It is replaced as soon as it is closed." if a.wait else "no     PS3Upload is open: not replaced (--wait waits for that)")
        while a.wait and runs():
            time.sleep(5)
        if runs():
            return True
    fresh = APP.with_suffix(".new")
    shutil.rmtree(fresh, ignore_errors=True)
    subprocess.run(["ditto", str(new), str(fresh)], check=True)
    shutil.rmtree(APP, ignore_errors=True)
    fresh.rename(APP)
    for dmg in (bundle / "dmg").glob("*.dmg"):
        shutil.copy(dmg, ROOT / "output/PS3Upload-mac.dmg")
    good = subprocess.run(["codesign", "-v", str(APP)]).returncode == 0
    told(f"{'ok    ' if good else 'FAILED'} {APP} is of {subprocess.check_output(['git', 'log', '-1', '--format=%h %s'], cwd=ROOT, text=True).strip()}")
    return good


# ---- the PS3 in the network

class NotNow(Exception):
    pass


def only_what_it_has(host):
    """The engine would replace the helper at its first word, and the loader and the Play program later."""
    try:
        with socket.create_connection((host, 9140), timeout=5) as s:
            has = s.makefile().readline().split()[-1]
    except (OSError, IndexError):
        raise NotNow("the helper does not run on the PS3") from None
    ours = (ROOT / "ps3/dist/helper.version").read_text().strip()
    if [int(n) for n in ours.split(".")] > [int(n) for n in has.split(".")]:
        raise NotNow(f"the PS3 has helper {has} and this build {ours}. Somebody near the PS3 says --renew the first time")


class Trial:
    """An engine of its own, with a state of its own: what the person has on the list stays as it is."""

    def __init__(self, host, port, renew):
        from first_test import Engine
        self.dir = tempfile.TemporaryDirectory()
        program = os.environ.get("ENGINE", str(ROOT / "engine/target/debug/ps3upload-engine"))
        env = {**os.environ, "PS3UPLOAD_PORT": str(port), "PS3UPLOAD_STATE_DIR": self.dir.name}
        self.process = subprocess.Popen([program], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.port, self.ask, self.found, self.failed = port, Engine(port), {}, []
        for _ in range(100):
            try:
                self.ask("GET", "/version")
                break
            except (Exception, SystemExit):  # noqa: BLE001: it is only starting
                time.sleep(0.1)
        try:
            self.add(host, renew)
        except BaseException:
            self.end()
            raise

    def add(self, host, renew):
        if not host:
            consoles = self.ask("POST", "/discover")
            if len(consoles) != 1:
                raise NotNow(f"{len(consoles)} PS3s answer in this network; name one with --host")
            host = consoles[0]["host"]
        if not renew:
            only_what_it_has(host)
        self.id = self.ask("POST", "/consoles", {"name": "PS3", "host": host})["id"]
        self.at = f"/consoles/{self.id}"

    def end(self):
        self.process.terminate()
        self.process.wait()
        self.dir.cleanup()

    def status(self):
        return self.ask("GET", f"{self.at}/status")

    def may(self):
        try:
            s = self.status()
        except RuntimeError as e:
            raise NotNow(f"the PS3 does not answer: {e}") from None
        warm = max(s["sensors"]["cpu_c"] or 0, s["sensors"]["rsx_c"] or 0)
        if (s["running"] or {}).get("state") != "menu":
            raise NotNow(f"the PS3 is not in its menu: {s['running']}")
        if warm >= TOO_WARM:
            raise NotNow(f"the PS3 has {warm} °C")
        return s

    def over(self, id):
        while True:
            job = next(j for j in self.ask("GET", "/transfers") if j["id"] == id)
            if job["status"] in ("done", "failed", "cancelled", "paused"):
                break
            time.sleep(0.1)
        if job["status"] != "done":
            raise RuntimeError(f"{job['status']}: {job['message']}")
        self.ask("DELETE", f"/transfers/{id}")
        return job

    def transfer(self, **body):
        return self.over(self.ask("POST", "/transfers", {"console": self.id, **body})["id"])

    def newest(self):
        return self.over(max(self.ask("GET", "/transfers"), key=lambda j: j["id"])["id"])

    def step(self, name, do):
        self.may()
        began = time.monotonic()
        try:
            said = do()
            for key, value in (said or {}).items():
                self.found[key] = value
            told(f"ok     {name}: {', '.join(f'{k} {v}' for k, v in (said or {}).items()) or 'as it should be'} ({time.monotonic() - began:.0f} s)")
        except NotNow:
            raise
        except Exception as e:  # noqa: BLE001: the next steps still tell something
            self.failed.append(name)
            told(f"FAILED {name}: {e}")


def files(folder):
    return {str(p.relative_to(folder)): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def same(a, b, what):
    if a != b:
        raise RuntimeError(f"{what} is not the same")


def trial(t, mb):
    from first_test import Page
    from pretend_disc import sfo
    folder, name = "/dev_hdd0/tmp/ps3upload-test", "TEST00001PS3UPLOAD"
    here = pathlib.Path(t.dir.name, "files")
    here.mkdir()
    quote = urllib.parse.quote

    def there_and_back():
        source = here / "a test ä.bin"
        source.write_bytes(os.urandom(mb << 20))
        began = time.monotonic()
        t.transfer(kind="upload", source=str(source), into=folder)
        up = time.monotonic() - began
        (here / "back").mkdir()
        began = time.monotonic()
        t.transfer(kind="download", source=f"{folder}/{source.name}", into=str(here / "back"))
        down = time.monotonic() - began
        same(hashlib.sha256(source.read_bytes()).digest(), hashlib.sha256((here / "back" / source.name).read_bytes()).digest(), "the file")
        return {"up_mb_s": round(mb / up, 2), "down_mb_s": round(mb / down, 2)}

    def many():
        source = here / "many"
        source.mkdir()
        [(source / f"{n}.txt").write_text(str(n)) for n in range(60)]
        began = time.monotonic()
        t.transfer(kind="upload", source=str(source), into=folder)
        return {"files_s": round(60 / (time.monotonic() - began), 1)}

    def on_the_ps3():
        source = here / "to copy"
        source.mkdir()
        (source / "large.bin").write_bytes(os.urandom(1 << 20) * mb)
        t.transfer(kind="upload", source=str(source), into=folder, options={"verify": True})
        began = time.monotonic()
        t.transfer(kind="copy", source=f"{folder}/to copy", into=f"{folder}/copy")
        copied = time.monotonic() - began
        t.transfer(kind="copy", source=f"{folder}/copy/to copy", into=f"{folder}/moved", options={"moves": True})
        size = t.ask("GET", f"{t.at}/size?path={quote(folder + '/moved/to copy')}")
        same(size["bytes"], mb << 20, "the copy")
        return {"copy_mb_s": round(mb / copied, 1)}

    def a_save():
        """A made-up one, so that it says nothing about anybody's."""
        user = t.ask("GET", f"{t.at}/saves")["users"][0]
        place = f"/dev_hdd0/home/{user}/savedata/{name}"
        aside = None
        try:
            before = None
            for turn in (b"first" * 9000, b"second" * 9000):
                source = here / turn[:5].decode() / name
                source.mkdir(parents=True)
                (source / "PARAM.SFO").write_bytes(sfo(CATEGORY="SD", TITLE="PS3Upload test", SAVEDATA_DIRECTORY=name))
                (source / "DATA.BIN").write_bytes(turn)
                t.ask("POST", f"{t.at}/saves/restore", {"source": str(source), "user": user})
                said = t.newest()["message"]
                back = here / f"back-{turn[:5].decode()}"
                back.mkdir()
                t.transfer(kind="download", source=place, into=str(back))
                same(files(source), files(back / name), "the save")
                if before:
                    aside = said.rsplit(" in ", 1)[1]
                    old = here / "aside"
                    old.mkdir()
                    t.transfer(kind="download", source=aside, into=str(old))
                    same(before, files(next(old.iterdir())), "the save from before")
                before = files(source)
        finally:
            for path in filter(None, (place, aside)):
                t.ask("POST", f"{t.at}/delete", {"path": path})

    def remote_play():
        """Longer than the PS3 sends good pictures in one session: the engine has to start another one in between."""
        if not t.ask("GET", f"{t.at}/remote-play/pairing")["paired"]:
            return {"play": "not paired"}
        page = Page(t.port, f"{t.at}/play?picture=true&menu=false")
        try:
            began = time.monotonic()
            page.until_picture()
            opened, start, watch = time.monotonic() - began, time.monotonic(), 34
            time.sleep(watch)
            page.watched(start, watch)
            at = [p for p in page.pictures if p >= start]
        finally:
            page.close()
        if len(at) < watch * 20:
            raise RuntimeError(f"only {len(at) / watch:.0f} pictures a second")
        time.sleep(6)  # until it is closed on the PS3
        pause = max(b - a for a, b in zip(at, at[1:]))
        return {"play_opens_s": round(opened, 1), "pictures_s": round(len(at) / watch, 1), "longest_pause_s": round(pause, 2), "sessions": page.resets + 1, "picture": "large" if page.large else "small"}

    try:
        t.step("a file there and back", there_and_back)
        t.step("many small files", many)
        t.step("a copy and a move on the PS3", on_the_ps3)
        t.step("a save there and back", a_save)
        t.step("Remote Play", remote_play)
    finally:
        try:
            t.ask("POST", f"{t.at}/delete", {"path": folder})
        except RuntimeError as e:
            told(f"left   {folder} is still on the PS3: {e}")


# Less is worse for these, more for the others.
LESS = {"up_mb_s", "down_mb_s", "files_s", "copy_mb_s", "pictures_s"}
MORE = {"play_opens_s", "longest_pause_s"}


def compared(found):
    """Against the middle of the last times: a network is slower now and then."""
    lines = HISTORY.read_text().splitlines()[-12:] if HISTORY.exists() else []
    before = [json.loads(line)["found"] for line in lines]
    worse = []
    for key in LESS | MORE:
        past = [b[key] for b in before if isinstance(b.get(key), (int, float))]
        if len(past) < 3 or key not in found:
            continue
        usual, now = statistics.median(past), found[key]
        if now < usual * 0.55 if key in LESS else now > usual * 1.8 + 0.3:
            worse.append(f"{key}: {now}, usually {usual}")
    return worse


def ps3(a):
    with subprocess.Popen(["pgrep", "-f", "ps3upload-(engine|desktop)"], stdout=subprocess.PIPE, text=True) as p:
        others = p.stdout.read().split()
    t = None
    try:
        t = Trial(a.host, a.port, a.renew)
        s = t.may()
        told(f"the PS3: helper {s['helper']}, {s['sensors']['cpu_c']} °C, fan {s['sensors']['fan_percent']} %, {len(others)} other PS3Upload here")
        trial(t, a.mb)
        s = t.may()
    except NotNow as e:
        told(f"no     not now: {e}")
        return not a.must
    finally:
        if t:
            t.end()
    found = {**t.found, "degrees": s["sensors"]["cpu_c"], "helper": s["helper"]}
    worse = compared(found)
    HISTORY.parent.mkdir(exist_ok=True)
    commit = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True).strip()
    with HISTORY.open("a") as f:
        f.write(json.dumps({"at": time.strftime("%Y-%m-%d %H:%M"), "commit": commit, "failed": t.failed, "found": found}) + "\n")
    for line in worse:
        told(f"SLOWER {line}")
    told(f"{'FAILED ' + ', '.join(t.failed) if t.failed else 'ok     all of it'}; kept in {HISTORY.relative_to(ROOT)}")
    return not t.failed


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("what", choices=["check", "mac", "ps3", "all"])
    p.add_argument("--wait", action="store_true", help="mac: until the app is closed")
    p.add_argument("--built", action="store_true", help="mac: the build is there already")
    p.add_argument("--host", help="ps3: its address; else the only one that answers")
    p.add_argument("--port", type=int, default=19877)
    p.add_argument("--mb", type=int, default=16)
    p.add_argument("--renew", action="store_true", help="ps3: newer programs of this build may go onto it")
    p.add_argument("--must", action="store_true", help="ps3: it is a mistake when the PS3 cannot be tried now")
    a = p.parse_args()
    steps = {"check": [check], "mac": [mac], "ps3": [ps3], "all": [check, mac, ps3]}[a.what]
    sys.exit(0 if all(step(a) for step in steps) else 1)


if __name__ == "__main__":
    main()
