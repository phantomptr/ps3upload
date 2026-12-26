#!/usr/bin/env python3
"""The first test on a real PS3, with its owner beside it. PS3Upload must be open on the PS3 and on this computer.

    python3 scripts/first_test.py            finds the PS3, then looks, shows a message, and sends one file and back
    python3 scripts/first_test.py --mb 100   the same with a larger file, for the speed
    python3 scripts/first_test.py --discs    also puts a small made-up disc image into the drive and takes it out
    python3 scripts/first_test.py --start BLES01234    also starts this game and closes it after 30 s: only with somebody at
                                             the TV, nothing open on the PS3, and a game whose save may be lost

It works through the app's own engine, writes only into /dev_hdd0/tmp/ps3upload-test, and with a USB drive in the PS3
into a folder of the same name there, and removes them again. It does not install, restart, pair, or change a setting. The names of games and saves are counted, not shown.
"""
import argparse
import hashlib
import json
import os
import pathlib
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

FOLDER = "/dev_hdd0/tmp/ps3upload-test"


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


def main():
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--port", type=int, default=19510)
    a.add_argument("--discs", action="store_true")
    a.add_argument("--start", metavar="ID")
    a.add_argument("--mb", type=int, default=8)
    a = a.parse_args()
    ask = Engine(a.port)
    failed = []

    def step(name, do):
        began = time.monotonic()
        try:
            said = do()
            print(f"ok     {name}: {said} ({time.monotonic() - began:.1f} s)", flush=True)
            return True
        except Exception as e:  # noqa: BLE001: the next steps still tell something
            failed.append(name)
            print(f"FAILED {name}: {e}", flush=True)
            return False

    version = ask("GET", "/version")
    print(f"PS3Upload {version['version']}, for the PS3: {version.get('ps3')}")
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
        id = ask("POST", "/transfers", {"console": known[0]["id"], **body})["id"]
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

    def discs():
        found = ask("GET", f"{at}/discs")
        known_ones = 0
        for d in found[:5]:
            query = urllib.parse.urlencode({"path": d["path"], "size": d["size"], "at": d["modified"]})
            known_ones += ask("GET", f"{at}/disc?{query}")["title"] is not None
        return f"{len(found)} disc images, {known_ones} titles in the first {len(found[:5])}"

    def made_up_disc():
        sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "ps3/test"))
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
        return f"started after {started:.1f} s, the PS3 said {running}, closed after {time.monotonic() - began:.1f} s, now {state()[0]['state']}"

    if step("look", look):
        stick = usb()
        step("message", message)
        step("games and saves", titles)
        step("what runs, and what is in the drive", state)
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
                    print("no     USB drive in the PS3: copying to one was not tried")
        finally:
            for folder in filter(None, (FOLDER, stick)):
                step(f"clean up {folder}", lambda: ask("POST", f"{at}/delete", {"path": folder}) is not None and "gone")
        step("look again", look)
    print("Bug report:", ask("POST", "/report")["path"])
    if failed:
        sys.exit(f"Not all went well: {', '.join(failed)}")
    print("All went well. Next, by hand: Play > the menu's picture; then control in a game.")


if __name__ == "__main__":
    main()
