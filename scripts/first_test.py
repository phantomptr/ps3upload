#!/usr/bin/env python3
"""The first test on a real PS3, with its owner beside it. PS3Upload must be open on the PS3 and on this computer.

    python3 scripts/first_test.py --all      everything below and more, one after the other, about 20 minutes: says what to
                                             look at, asks before anything that matters, and keeps what came out in output/
    python3 scripts/first_test.py            finds the PS3, then looks, shows a message, and sends one file and back
    python3 scripts/first_test.py --mb 100   the same with a larger file, for the speed
    python3 scripts/first_test.py --discs    also puts a small made-up disc image into the drive and takes it out
    python3 scripts/first_test.py --care     the fan and the clock only, 5 minutes, somebody at the TV: Smart cooling on and off, the
                                             clock read and, after a yes, set, and a restart from the PS3's own menu with cooling on.
                                             The fan is the PS3's own again at the end
    python3 scripts/first_test.py --start BLES01234    also starts this game and closes it after 30 s: only with somebody at
                                             the TV, nothing open on the PS3, and a game whose save may be lost

It works through the app's own engine, writes only into /dev_hdd0/tmp/ps3upload-test, and with a USB drive in the PS3
into a folder of the same name there, and removes them again. Without --all it does not install, restart, or change a setting;
with it, only after a yes: a game is started, one save of that game is put back, PS3Upload installs itself again, the PS3
restarts. It never pairs. What is kept has no names of games or saves in it, only the game's number.
"""
import argparse
import base64
import hashlib
import json
import os
import pathlib
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
FOLDER = "/dev_hdd0/tmp/ps3upload-test"
# Never started here: the first one gives a black screen on the PS3 this is used with (its owner, 2026-12-25).
NOT_STARTED = ("BLES01976",)
TOO_WARM = 80
REST = [0, 0, 0, 128, 128, 128, 128]
CROSS = [0, 0x40, 0, 128, 128, 128, 128]


class Engine:
    def __init__(self, port):
        self.base = f"http://127.0.0.1:{port}/api"

    def __call__(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base + path, data, {"content-type": "application/json"}, method=method)
        try:
            with urllib.request.urlopen(request, timeout=90) as answer:
                return json.load(answer)
        except urllib.error.HTTPError as e:
            raise RuntimeError(json.load(e).get("error", str(e))) from None
        except urllib.error.URLError as e:
            sys.exit(f"The app does not answer ({e.reason}). Start PS3Upload on this computer first.")


class Page:
    """The Play page's connection to the engine, as much of it as is needed to watch."""

    def __init__(self, port, path):
        self.s = socket.create_connection(("127.0.0.1", port), timeout=45)
        self.s.sendall(f"GET /api{path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nConnection: Upgrade\r\n"
                       f"Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {base64.b64encode(bytes(16)).decode()}\r\n\r\n".encode())
        self.f = self.s.makefile("rb")
        if b" 101 " not in self.f.readline():
            raise RuntimeError("the app does not open Play")
        while self.f.readline().strip():
            pass
        self.pictures, self.resets, self.error, self.ready, self.large = [], 0, None, None, False
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        try:
            while True:
                kind, n = self.f.read(2)
                n &= 127
                if n > 125:
                    n = struct.unpack(">H" if n == 126 else ">Q", self.f.read(2 if n == 126 else 8))[0]
                data = self.f.read(n)
                if kind & 15 == 1:
                    said = json.loads(data)
                    if said["type"] == "ready":
                        self.ready = said
                    elif said["type"] == "reset":
                        self.resets += 1
                    else:
                        self.error = said.get("text")
                elif data and data[0] in (1, 2, 5, 6):  # 5 and 6: the large ones
                    self.pictures.append(time.monotonic())
                    self.large = data[0] > 4
        except (OSError, ValueError):
            pass

    def press(self, pad):
        self.s.sendall(bytes([0x82, 0x80 | len(pad)]) + bytes(4) + bytes(pad))

    def until_picture(self, seconds=45):
        end = time.monotonic() + seconds
        while not self.pictures:
            if self.error or (self.ready and not self.ready["picture"]):
                raise RuntimeError(self.error or self.ready["why"])
            if time.monotonic() > end:
                raise RuntimeError("no picture came")
            time.sleep(0.05)

    def watched(self, since, seconds):
        at = [t for t in self.pictures if t >= since]
        gaps = [b - a for a, b in zip([since, *at], [*at, since + seconds])]
        said = f"{len(at) / seconds:.1f} pictures a second, longest pause {max(gaps):.1f} s, {self.resets} new starts of the picture"
        if self.error:
            raise RuntimeError(f"{self.error}; {said}")
        if not at:
            raise RuntimeError(f"the picture stopped; {said}")
        return said

    def close(self):
        try:
            self.s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.s.close()


def main():
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--port", type=int, default=19510)
    a.add_argument("--discs", action="store_true")
    a.add_argument("--start", metavar="ID")
    a.add_argument("--mb", type=int)
    a.add_argument("--all", action="store_true")
    a.add_argument("--care", action="store_true")
    # For the rehearsal with a pretend PS3 (tests/pretend_first_test.py): shorter waits, and where its helper is.
    a.add_argument("--hold", type=float, default=1, help=argparse.SUPPRESS)
    a.add_argument("--helper-port", type=int, help=argparse.SUPPRESS)
    a = a.parse_args()
    a.mb = a.mb or (40 if a.all else 8)
    a.discs = a.discs or a.all
    if a.start in NOT_STARTED:
        sys.exit(f"{a.start} is not started by this script.")
    ask = Engine(a.port)
    failed = []
    kept = None
    if a.all or a.care:
        kept = ROOT / "output" / time.strftime("first-test-%Y-%m-%d-%H%M%S.txt")
        kept.parent.mkdir(exist_ok=True)

    def tell(text):
        """Also into the file, at once: should the PS3 stand still, its last line says what was going on."""
        print(text, flush=True)
        if kept:
            with kept.open("a") as f:
                f.write(f"{time.strftime('%H:%M:%S')} {text}\n")

    def yes(question):
        said = ""
        while said[:1].lower() not in ("y", "n"):
            said = input(f"\n>>> {question} (y/n) ").strip()
        tell(f"asked  {question} {said}")
        return said[0].lower() == "y"

    def seen(question):
        if not yes(question):
            raise RuntimeError(f"no: {input('>>> What do you see? ').strip()}")
        return "seen"

    def step(name, do):
        began = time.monotonic()
        if a.all:
            tell(f"now    {name}")
        try:
            said = do()
            tell(f"ok     {name}: {said} ({time.monotonic() - began:.1f} s)")
            return True
        except Exception as e:  # noqa: BLE001: the next steps still tell something
            failed.append(name)
            tell(f"FAILED {name}: {e}")
            return False

    version = ask("GET", "/version")
    tell(f"PS3Upload {version['version']}, for the PS3: {version.get('ps3')}")
    known = ask("GET", "/consoles")
    if not known:
        found = ask("POST", "/discover")
        if len(found) != 1:
            sys.exit(f"Found {len(found)} PS3s. Is PS3Upload open on yours? Add it in the app, then run this again.")
        known = [ask("POST", "/consoles", {"host": found[0]["host"]})]
    at = f"/consoles/{known[0]['id']}"

    def look():
        s = ask("GET", f"{at}/status")
        c = s["sensors"]
        return f"helper {s['helper']}, {c['cpu_c']}/{c['rsx_c']} °C, fan {c['fan_percent']} % (taken: {c['fan_taken']}), {len(s['volumes'])} drives, starts with the PS3: {s['starts_with_ps3']}"

    def transfer(body):
        return over(ask("POST", "/transfers", {"console": known[0]["id"], **body})["id"])

    def over(id, ask=ask):
        while True:
            job = next(j for j in ask("GET", "/transfers") if j["id"] == id)
            if job["status"] in ("done", "failed", "cancelled", "paused"):
                break
            time.sleep(0.2)
        if job["status"] == "done":
            ask("DELETE", f"/transfers/{id}")
            return job
        raise RuntimeError(f"{job['status']}: {job['message']}")

    def there_and_back():
        with tempfile.TemporaryDirectory() as t:
            here = pathlib.Path(t, "a test.bin")
            here.write_bytes(os.urandom(a.mb << 20))
            began = time.monotonic()
            transfer({"kind": "upload", "source": str(here), "into": FOLDER})
            up = time.monotonic() - began
            back = pathlib.Path(t, "back")
            back.mkdir()
            began = time.monotonic()
            transfer({"kind": "download", "source": f"{FOLDER}/a test.bin", "into": str(back)})
            down = time.monotonic() - began
            if hashlib.sha256((back / "a test.bin").read_bytes()).digest() != hashlib.sha256(here.read_bytes()).digest():
                raise RuntimeError("the file came back different")
            return f"the same, {a.mb / up:.1f} MB/s to the PS3, {a.mb / down:.1f} MB/s back"

    def many():
        with tempfile.TemporaryDirectory() as t:
            folder = pathlib.Path(t, "many")
            folder.mkdir()
            for i in range(100):
                (folder / f"{i}.txt").write_text(str(i))
            began = time.monotonic()
            transfer({"kind": "upload", "source": str(folder), "into": FOLDER})
            return f"{100 / (time.monotonic() - began):.0f} small files a second"

    def seconds(body):
        began = time.monotonic()
        job = transfer(body)
        return job, time.monotonic() - began

    def checked():
        """The PS3 reads its drive again and adds it up: how fast is that?"""
        with tempfile.TemporaryDirectory() as t:
            here = pathlib.Path(t, "to copy", "large.bin")
            here.parent.mkdir()
            here.write_bytes(os.urandom(1 << 20) * a.mb)
            (here.parent / "small.txt").write_text("PS3Upload")
            body = {"kind": "upload", "source": str(here.parent), "into": FOLDER}
            plain = seconds(body)[1]
            full = seconds({**body, "options": {"verify": True}})[1]
            return f"{a.mb} MB in {plain:.1f} s, with the full check {full:.1f} s"

    def on_the_ps3(into, moves=False):
        _, took = seconds({"kind": "copy", "source": f"{FOLDER}/to copy", "into": into, "options": {"moves": moves}})
        there = ask("GET", f"{at}/size?path={urllib.parse.quote(into + '/to copy')}")
        if (there["bytes"], there["files"]) != (a.mb * (1 << 20) + 9, 2):
            raise RuntimeError(f"not all of it is there: {there}")
        return f"{a.mb / took:.1f} MB/s"

    def sizes():
        games = ask("GET", f"{at}/games")
        began, total, longest = time.monotonic(), 0, 0
        for g in games:
            one = time.monotonic()
            total += ask("GET", f"{at}/size?path={urllib.parse.quote(g['path'])}")["bytes"]
            longest = max(longest, time.monotonic() - one)
        return f"{len(games)} games, {total / 1e9:.1f} GB, counted in {time.monotonic() - began:.1f} s, the slowest in {longest:.1f} s"

    def usb():
        drives = [v["path"] for v in ask("GET", f"{at}/status")["volumes"] if v["path"].startswith("/dev_usb")]
        return drives[0] + "/ps3upload-test" if drives else None

    def message():
        ask("POST", f"{at}/notify", {"message": "PS3Upload: the test works. ÄÖÜ é ñ あ"})
        return "look at the TV: is it there, with all its letters?"

    def titles():
        games = ask("GET", f"{at}/games")
        s = ask("GET", f"{at}/saves")
        pictures = 0
        for g in games[:5]:
            try:
                urllib.request.urlopen(f"{ask.base}{at}/picture?path={urllib.parse.quote(g['path'])}", timeout=30).read()
                pictures += 1
            except urllib.error.HTTPError:
                pass
        return f"{len(games)} games and apps ({pictures} pictures in the first {len(games[:5])}), {len(s['saves'])} saves of {len(s['users'])} users"

    def state():
        s = ask("GET", f"{at}/status")
        return s["running"], s["disc"]

    def look_at_state():
        running, disc = state()
        return f"{running and running['state']}, in the drive: {disc and disc['what']}"

    def discs():
        found = ask("GET", f"{at}/discs")
        known_ones = 0
        for d in found[:5]:
            query = urllib.parse.urlencode({"path": d["path"], "size": d["size"], "at": d["modified"]})
            known_ones += ask("GET", f"{at}/disc?{query}")["title"] is not None
        return f"{len(found)} disc images, {known_ones} titles in the first {len(found[:5])}"

    def made_up_disc():
        sys.path.insert(0, str(ROOT / "ps3/test"))
        from pretend_disc import ps3_disc
        image = "/dev_hdd0/PS3ISO/ps3upload-test.iso"
        with tempfile.TemporaryDirectory() as t:
            here = pathlib.Path(t, "ps3upload-test.iso")
            here.write_bytes(ps3_disc("PS3Upload test", "TEST00001", b"\x89PNG\r\n\x1a\n").ljust(1 << 20, b"\0"))
            transfer({"kind": "upload", "source": str(here), "into": "/dev_hdd0/PS3ISO"})
        try:
            began = time.monotonic()
            ask("POST", f"{at}/disc", {"path": image})
            took, loaded = time.monotonic() - began, state()[1]
            files = [e["name"] for e in ask("GET", f"{at}/files?path=/dev_bdvd")["entries"]]
            ask("POST", f"{at}/disc", {"path": None})
            return f"in after {took:.1f} s as {loaded['what']}, on the disc: {files}, then: {state()[1]['what']}"
        finally:
            ask("POST", f"{at}/delete", {"path": image})

    def start_and_close():
        game = next((g for g in ask("GET", f"{at}/games") if g["id"] == a.start), None)
        if not game:
            raise RuntimeError(f"{a.start} is not on the PS3")
        began = time.monotonic()
        ask("POST", f"{at}/start", {"path": game["path"]})
        started = time.monotonic() - began
        time.sleep(30)
        running = state()[0]
        began = time.monotonic()
        ask("POST", f"{at}/close", {"id": running["id"] if running else None})
        return f"started after {started:.1f} s, the PS3 said {running and (running['state'], running['id'])}, closed after {time.monotonic() - began:.1f} s, now {state()[0]['state']}"

    # ---- only with --all, and its owner at the TV

    def remote_play():
        page = Page(a.port, f"{at}/play?picture=true&menu=false")
        try:
            began = time.monotonic()
            page.until_picture()
            opened, watch = time.monotonic() - began, 45 * a.hold
            since = time.monotonic()
            time.sleep(watch)
            return f"the picture was there after {opened:.1f} s; {page.watched(since, watch)}"
        finally:
            page.close()
            time.sleep(8 * a.hold)  # the engine leads the PS3 back to its menu

    def pick():
        games = [g for g in ask("GET", f"{at}/games") if g["kind"] == "game" and g["id"] not in NOT_STARTED and "minecraft" not in g["title"].lower()]
        print("\nWhich game may be started? Its save may be lost, though a copy is made first.")
        for n, g in enumerate(games, 1):
            print(f"  {n}  {g['title']} ({g['id']})")
        while True:
            said = input(">>> Its number, or Enter for none: ").strip()
            if not said:
                return None
            if said.isdigit() and 0 < int(said) <= len(games):
                return games[int(said) - 1]

    def runs():
        return state()[0] or {"state": "?", "id": None}

    def until_runs(what, seconds):
        end = time.monotonic() + seconds
        while runs()["state"] != what:
            if time.monotonic() > end:
                raise RuntimeError(f"after {seconds:.0f} s the PS3 says {runs()['state']}, not {what}")
            time.sleep(2 * a.hold)

    def close_game():
        now = runs()
        if now["state"] == "game":
            ask("POST", f"{at}/close", {"id": now["id"]})
        until_runs("menu", 60)

    def play_a_game(game):
        ask("POST", f"{at}/start", {"path": game["path"]})
        # Nothing is asked of a game that is starting.
        time.sleep(20 * a.hold)
        until_runs("game", 60)
        input("\n>>> The game starts. Press Enter when its title or its menu is on the TV. ")
        page = Page(a.port, f"{at}/play?picture=true&menu=false")
        try:
            page.until_picture()
            since, watch = time.monotonic(), 45 * a.hold
            time.sleep(watch)
            said = page.watched(since, watch)
            input("\n>>> Look at the TV now, and press Enter: the computer then presses X once. ")
            page.press(CROSS)
            time.sleep(0.15)
            page.press(REST)
            seen("Did the game take the X?")
            return said
        finally:
            page.close()

    def a_save(game):
        mine = [s for s in ask("GET", f"{at}/saves")["saves"] if s["name"].startswith(game["id"])]
        if not mine:
            return "this game has no save: not tried"
        save, folder = mine[0], pathlib.Path(kept).with_suffix("")

        def get(into):
            into.mkdir(parents=True)
            transfer({"kind": "download", "source": save["path"], "into": str(into)})
            there = into / save["name"]
            return there, {p.relative_to(there): p.read_bytes() for p in there.rglob("*") if p.is_file()}
        copy, before = get(folder / "before")
        ask("POST", f"{at}/saves/restore", {"source": str(copy), "user": save["user"]})
        over(max(ask("GET", "/transfers"), key=lambda j: j["id"])["id"])
        after = get(folder / "after")[1]
        if before != after or not before:
            raise RuntimeError(f"it is not the same any more; the copy of before is in {copy}")
        return f"{len(before)} files, the same after they were put back; a copy stays in output/"

    def sonys_root():
        with tempfile.TemporaryDirectory() as t:
            transfer({"kind": "download", "source": "/dev_flash/data/cert/CA05.cer", "into": t})
            theirs = pathlib.Path(t, "CA05.cer").read_bytes()
        if b"BEGIN CERTIFICATE" in theirs:
            theirs = base64.b64decode(b"".join(line for line in theirs.splitlines() if b"-----" not in line))
        if (ROOT / "engine/crates/ps3upload-engine/src/sony-root-05.rsa").read_bytes() not in theirs:
            raise RuntimeError("the PS3 has another one than the app")
        return "the one the app trusts is the PS3's own"

    def installs_by_itself():
        """An engine of its own, that is allowed to let the PS3's menu install."""
        program = pathlib.Path(os.environ.get("ENGINE", ROOT / "engine/target/debug/ps3upload-engine"))
        package = ROOT / "ps3/dist/PS3Upload.pkg"
        with socket.create_server(("127.0.0.1", 0)) as s:
            port = s.getsockname()[1]
        with tempfile.TemporaryDirectory() as t:
            env = {**os.environ, "PS3UPLOAD_PORT": str(port), "PS3UPLOAD_STATE_DIR": t, "PS3UPLOAD_INSTALL_BY_ITSELF": "1"}
            engine = subprocess.Popen([program], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                for _ in range(100):
                    try:
                        socket.create_connection(("127.0.0.1", port), 1).close()
                        break
                    except OSError:
                        time.sleep(0.1)
                own = Engine(port)
                id = own("POST", "/consoles", {"host": known[0]["host"], **({"helper_port": a.helper_port} if a.helper_port else {})})["id"]
                job = own("POST", "/transfers", {"kind": "upload", "console": id, "source": str(package), "into": "/dev_hdd0/packages", "options": {"install": True}})
                said = over(job["id"], own)["message"]
            finally:
                engine.kill()
                engine.wait()
        if "by itself" not in str(said) and "adds it to its menu" not in str(said):
            raise RuntimeError(f"the PS3 left it to Package Manager: {said}")
        return seen("Did the TV show an installation, and is PS3Upload still in the menu under Game?")

    def starts_with_it():
        was = ask("GET", f"{at}/status")["starts_with_ps3"]
        ask("POST", f"{at}/boot", {"on": True})
        began = time.monotonic()
        ask("POST", f"{at}/power", {"action": "restart"})
        time.sleep(50 * a.hold)
        while True:
            try:
                s = ask("GET", f"{at}/status")
                break
            except RuntimeError:
                if time.monotonic() - began > 300:
                    raise RuntimeError("5 minutes after the restart nothing answers. Open PS3Upload on the PS3") from None
                time.sleep(3 * a.hold)
        up = time.monotonic() - began
        print("The PS3 is back. It now stays as it is for two and a half minutes.")
        time.sleep(150 * a.hold)
        s = ask("GET", f"{at}/status")
        if not s["starts_with_ps3"]:
            raise RuntimeError("it answers, but took itself out of the start again")
        if not was and not yes("Works. Shall PS3Upload go on starting with the PS3?"):
            ask("POST", f"{at}/boot", {"on": False})
        return f"answers {up:.0f} s after the restart, and is still there 150 s later"

    zone = (time.localtime().tm_gmtoff or 0) // 60  # as the page tells it

    def care():
        """What the fan and the clock do now."""
        return ask("GET", f"{at}/status?zone={zone}")

    def fan_line(s):
        return f"{s['sensors']['cpu_c']}/{s['sensors']['rsx_c']} °C, fan {s['sensors']['fan_percent']} %, with {s['fan']['holder']}"

    def smart_cooling():
        s = care()
        if not s["fan"]:
            return "this PS3 does not let PS3Upload have its fan"
        lines = [f"before: {fan_line(s)}"]
        ask("POST", f"{at}/fan", {"choice": "balanced"})
        for after in (3, 12, 25, 45):
            time.sleep((after - (0, 3, 12, 25)[(3, 12, 25, 45).index(after)]) * a.hold)
            s = care()
            lines.append(f"{after} s: {fan_line(s)}")
            tell(f"       {lines[-1]}")
            if s["fan"]["trouble"]:
                raise RuntimeError(f"it did not stay: {lines}")
        if s["fan"]["holder"] != "ours":
            raise RuntimeError(f"the PS3 did not let it: {lines}")
        return "; ".join(lines)

    def fan_back():
        ask("POST", f"{at}/fan", {"choice": "auto"})
        time.sleep(20 * a.hold)
        s = care()
        if s["fan"] and s["fan"]["holder"] != "ps3":
            ask("POST", f"{at}/fan", {"choice": "auto"})  # Cobra may have set one more speed
            time.sleep(10 * a.hold)
            s = care()
            if s["fan"]["holder"] != "ps3":
                raise RuntimeError(f"{fan_line(s)}. Turn the PS3 off and on")
        return fan_line(s) if s["fan"] else "never taken"

    def clock_read():
        s = care()["clock"]
        if not s:
            return "the PS3 does not say"
        said = ask("GET", f"{at}/clock")
        try:
            said = ask("GET", f"{at}/clock?network=true")
        except RuntimeError as e:  # some networks do not let the question out
            said["network"] = str(e)
        return f"{s}; {said}"

    def clock_set():
        ask("POST", f"{at}/clock", {"set": True, "zone": zone})
        s = care()["clock"]
        if s["shown"] is None or abs(s["shown"]) > 3:
            raise RuntimeError(f"it did not take it: {s}")
        return seen("Does the TV show the right time, at the top right of the menu? (It may take a minute.)")

    def restart_with_cooling():
        """Nobody tells Cobra to stop then: does the fan keep a speed that nobody looks after?"""
        ask("POST", f"{at}/fan", {"choice": "balanced"})
        time.sleep(15 * a.hold)
        lines = [f"before: {fan_line(care())}"]
        input("\n>>> Restart the PS3 from its own menu now (hold the PS button, or Users > Turn Off System). When its menu is back, open PS3Upload on it if it does not start by itself. Then press Enter ")
        end = time.monotonic() + 240
        while True:
            try:
                s = care()
                break
            except RuntimeError:
                if time.monotonic() > end:
                    raise RuntimeError("the PS3 does not answer. Is PS3Upload open on it?") from None
                time.sleep(3 * a.hold)
        lines.append(f"after: {fan_line(s)}")
        for after in (30, 60):
            time.sleep(30 * a.hold)
            lines.append(f"{after} s: {fan_line(care())}")
        return "; ".join(lines)

    def the_care():
        step("the clock, only read", clock_read)
        if not care()["fan"]:
            tell("no     control of the fan here (Cobra 8.4 or newer can)")
        elif yes("The fan next: Smart cooling for a minute. It may be loud for half of that. Go on?"):
            try:
                if step("Smart cooling", smart_cooling) and yes("With cooling on, may the PS3 restart? You do that at the PS3."):
                    step("a restart with cooling on", restart_with_cooling)
            finally:
                step("the fan is the PS3's again", fan_back)
        if (care()["clock"] or {}).get("shown") is not None and yes("May the PS3's clock be set to the time of this computer?"):
            step("the clock is set", clock_set)

    def cool_and_there():
        """Between the parts: does it answer, and is it cool enough to go on?"""
        try:
            warmest = max(ask("GET", f"{at}/status")["sensors"][k] or 0 for k in ("cpu_c", "rsx_c"))
        except RuntimeError as e:
            tell(f"The PS3 does not answer: {e}")
            tell(f"asked  What does the TV show? {input('>>> What does the TV show? ').strip()}")
            return False
        if warmest >= TOO_WARM:
            tell(f"Stopped: the PS3 has {warmest} °C. Let it cool down first.")
        return warmest < TOO_WARM

    def the_rest():
        if not cool_and_there():
            return
        step("Sony's certificate", sonys_root)
        if yes("Remote Play in the menu for a minute? Leave the controller alone meanwhile."):
            step("Remote Play in the menu", remote_play)
        game = cool_and_there() and pick()
        if game:
            step(f"start {game['id']}, and Remote Play in it", lambda: play_a_game(game))
            if not cool_and_there() or not step(f"close {game['id']}", lambda: close_game() or "back in the menu"):
                return
            if yes("Copy this game's save to the computer, put it back, and compare?"):
                step("a save there and back", lambda: a_save(game))
        if cool_and_there() and yes("May the PS3 install PS3Upload again by itself, with nobody pressing anything?"):
            step("installs by itself", installs_by_itself)
        if cool_and_there():
            the_care()
        if cool_and_there() and yes("Last: may the PS3 restart now, with PS3Upload starting by itself? About five minutes."):
            step("start with the PS3", starts_with_it)

    if a.all:
        print("\nThe PS3 is closed, on, in its menu, and PS3Upload is open on it. A USB drive (FAT32) in it is good to have.")
        print("Stop at any time with Ctrl+C. Should the PS3 stand still: hold its power button until it is off.")
        if not yes("Is all of that so?"):
            sys.exit("Then later.")
    if a.care and not a.all:
        if step("look", look):
            the_care()
            step("look again", look)
    elif step("look", look):
        stick = usb()
        step("message", message)
        if a.all:
            step("the message on the TV", lambda: seen("Is there a message on the TV, with all its letters: ÄÖÜ é ñ あ?"))
        step("games and saves", titles)
        step("what runs, and what is in the drive", look_at_state)
        step("disc images", discs)
        if a.discs:
            step("a made-up disc", made_up_disc)
        if a.start:
            step(f"start and close {a.start}", start_and_close)
        try:
            step("one file there and back", there_and_back)
            step("many small files", many)
            step("the size of the games", sizes)
            if step("the full check", checked):
                step("a copy on the internal drive", lambda: on_the_ps3(f"{FOLDER}/copy"))
                if stick:
                    step("a copy to the USB drive", lambda: on_the_ps3(stick))
                    step("moved to the USB drive", lambda: on_the_ps3(stick, moves=True))
                else:
                    tell("no     USB drive in the PS3: copying to one was not tried")
        finally:
            for folder in filter(None, (FOLDER, stick)):
                step(f"clean up {folder}", lambda: ask("POST", f"{at}/delete", {"path": folder}) is not None and "gone")
        if a.all:
            the_rest()
        step("look again", look)
    print("Bug report:", ask("POST", "/report")["path"])
    if kept:
        print("What came out:", kept)
    if failed:
        sys.exit(f"Not all went well: {', '.join(failed)}")
    print("All went well." if a.all else "All went well. Next: --all.")


if __name__ == "__main__":
    main()
