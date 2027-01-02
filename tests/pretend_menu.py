#!/usr/bin/env python3
"""PS3Upload's engine and helper against Emutron's PS3 menu: games, disc images and drives that go wrong.

    make -C ps3 && (cd engine && cargo build) && python3 tests/pretend_menu.py [NAMES]

Needs ../emutron (its old name ../console-testbed works too, or TESTBED) with consoles/ps3_menu.py, and a C compiler. The menu there has the times measured on
a real PS3, and what froze that one is a failure here. Every scenario has an engine and a PS3 of its own; they run side by
side. Nothing here reaches a real console: everything is on 127.0.0.1.
"""
import concurrent.futures
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, os.environ.get("TESTBED") or next((str(d) for d in (ROOT.parent / "emutron", ROOT.parent / "console-testbed") if d.is_dir()), ""))
try:
    from consoles import ps3_menu  # noqa: E402
except ImportError:
    sys.exit("This Emutron is older than its PS3 menu (2026-12-26): git pull there")

ENGINE = os.environ.get("ENGINE", str(ROOT / "engine/target/debug/ps3upload-engine"))
MB = 1 << 20
SAVE = "/dev_hdd0/home/00000001/savedata/BLUS30000-SAVE"


class No(Exception):
    """The engine said no."""


class Rig:
    def __init__(self, tmp, program, **settings):
        self.tmp = pathlib.Path(tmp)
        self.ps3 = ps3_menu.Menu(program, self.tmp / "ps3", **{"scale": 0.05, **settings}).start()
        for d in ("dev_hdd0/PS3ISO", "dev_usb000/PS3ISO", "dev_hdd0/home/00000001/savedata"):
            (self.ps3.folder / d).mkdir(parents=True)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        env = {**os.environ, "PS3UPLOAD_PORT": str(self.port), "PS3UPLOAD_STATE_DIR": str(self.tmp / "state"), "PS3UPLOAD_REPORT_DIR": str(self.tmp)}
        self.engine = subprocess.Popen([ENGINE], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(200):
            try:
                self.ask("GET", "/version")
                break
            except OSError:
                time.sleep(0.05)
        self.console = self.ask("POST", "/consoles", {"host": "127.0.0.1", "helper_port": self.ps3.port})["id"]
        self.at = f"/consoles/{self.console}"

    def close(self, well):
        self.engine.kill()
        self.engine.wait()
        # Raises when a real PS3 would stand still now.
        self.ps3.stop() if well else self.ps3.kill()

    def ask(self, method, path, body=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}/api{path}", method=method,
                                   data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(r, timeout=60) as a:
                return json.load(a)
        except urllib.error.HTTPError as e:
            raise No(json.load(e)["error"]) from None

    def refuses(self, why, method, path, body=None):
        try:
            answer = self.ask(method, path, body)
        except No as e:
            assert why in str(e), f"{path}: {e}"
            return
        raise AssertionError(f"{path} {body} was not refused: {answer}")

    def status(self):
        return self.ask("GET", f"{self.at}/status")

    def there(self, on_ps3):
        return self.ps3.folder / on_ps3.strip("/")

    def file(self, name, data):
        p = self.tmp / "src" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return p

    def game(self, id, title):
        g = self.there(f"/dev_hdd0/game/{id}")
        (g / "USRDIR").mkdir(parents=True)
        (g / "USRDIR/EBOOT.BIN").write_bytes(b"SCE\0")
        (g / "PARAM.SFO").write_bytes(ps3_menu.sfo(TITLE=title, TITLE_ID=id, CATEGORY="HG", APP_VER="01.00"))
        return f"/dev_hdd0/game/{id}"

    def send(self, source, into, **options):
        return self.ask("POST", "/transfers", {"kind": "upload", "console": self.console, "source": str(source), "into": into, "options": options})["id"]

    def job(self, id):
        return next(j for j in self.ask("GET", "/transfers") if j["id"] == id)

    def until(self, id, what, seconds=60):
        end = time.monotonic() + seconds
        while True:
            j = self.job(id)
            if what(j):
                return j
            assert time.monotonic() < end, (j, self.ps3.log()[-6:])
            time.sleep(0.02)

    def over(self, id):
        return self.until(id, lambda j: j["status"] in ("done", "failed", "cancelled"))

    def to_the_end(self, id, tries=6):
        """Goes on after every stop, as a person would."""
        for _ in range(tries):
            j = self.until(id, lambda j: j["status"] in ("done", "failed", "paused", "cancelled"))
            if j["status"] in ("done", "cancelled"):
                return j
            self.ask("POST", f"/transfers/{id}/resume")
        raise AssertionError(self.job(id))

    def plays(self, id):
        """Until the PS3 says that this one runs."""
        end = time.monotonic() + 20
        while (now := self.status()["running"])["id"] != id:
            assert time.monotonic() < end, now
            time.sleep(0.05)
        return now


def a_game_starts_and_ends(rig):
    """The app looks all the time, also while the menu takes itself apart; and the next one starts right after."""
    one, two = rig.game("BLUS30000", "Paper Boats"), rig.game("NPUB31000", "Kite Season")
    looks, stop = [], threading.Event()

    def look():
        while not stop.is_set():
            looks.append(rig.status()["running"]["state"])
    watcher = threading.Thread(target=look)
    watcher.start()
    try:
        for path, id, title in ((one, "BLUS30000", "Paper Boats"), (two, "NPUB31000", "Kite Season"), (one, "BLUS30000", "Paper Boats")):
            rig.ask("POST", f"{rig.at}/start", {"path": path})
            assert rig.plays(id)["title"] == title
            assert rig.ps3.state()["app_home"].endswith(path), rig.ps3.state()
            rig.ask("POST", f"{rig.at}/close", {"id": id})
    finally:
        stop.set()
        watcher.join()
    assert {"game", "busy"} <= set(looks), set(looks)
    rig.ps3.until(menu="calm")
    # The engine holds it for some seconds more, so that Remote Play does not come too early.
    end = time.monotonic() + 15
    while rig.status()["running"]["state"] == "busy" and time.monotonic() < end:
        time.sleep(0.2)
    assert rig.status()["running"] == {"state": "menu", "id": None, "title": None}


def another_game_by_now(rig):
    """Somebody at the PS3 ends the game and starts another one: that one stays open."""
    rig.game("BLUS30000", "Paper Boats")
    rig.ps3.press("BLUS30000", "Paper Boats")
    rig.plays("BLUS30000")
    rig.ps3.quit()
    rig.ps3.until(menu="calm")
    rig.ps3.press("BLES11111", "Something Else")
    rig.ps3.until(menu="game")
    assert rig.status()["running"]["title"] != "Paper Boats", "the old one's name for the new one"
    rig.refuses("Another game runs by now: Something Else", "POST", f"{rig.at}/close", {"id": "BLUS30000"})
    assert rig.ps3.state()["menu"] == "game"
    rig.ask("POST", f"{rig.at}/delete", {"path": "/dev_hdd0/game/BLUS30000"})  # it does not run any more
    rig.ps3.quit()


def what_runs_is_left_alone(rig):
    path = rig.game("BLUS30000", "Paper Boats")
    image = "/dev_hdd0/PS3ISO/a.iso"
    rig.there(image).write_bytes(ps3_menu.disc_image())
    rig.ask("POST", f"{rig.at}/start", {"path": path})
    rig.plays("BLUS30000")
    rig.refuses("Close it first", "POST", f"{rig.at}/delete", {"path": path})
    rig.refuses("not in its menu", "POST", f"{rig.at}/start", {"path": image})
    rig.refuses("not in its menu", "POST", f"{rig.at}/disc", {"path": image})
    rig.refuses("not in its menu", "POST", f"{rig.at}/disc", {"path": None})
    assert rig.there(path).is_dir() and rig.ps3.state()["menu"] == "game"
    rig.ask("POST", f"{rig.at}/close", {"id": None})


def disc_images(rig):
    for name, system in (("PS3ISO/a.iso", "ps3"), ("PS2ISO/b.iso", "ps2"), ("PSXISO/c.bin", "ps1"), ("DVDISO/d.iso", "dvd")):
        rig.there(f"/dev_hdd0/{name}").parent.mkdir(exist_ok=True)
        rig.there(f"/dev_hdd0/{name}").write_bytes(ps3_menu.disc_image(system))
    discs = rig.ask("GET", f"{rig.at}/discs")
    assert len(discs) == 4, discs
    for d in discs:
        info = rig.ask("GET", f"{rig.at}/disc?" + urllib.parse.urlencode({"path": d["path"], "size": d["size"], "at": d["modified"]}))
        assert info["system"] == d["system"], (d, info)
        # One after the other, without taking the last one out first.
        rig.ask("POST", f"{rig.at}/disc", {"path": d["path"]})
        assert rig.status()["disc"] == {"what": d["system"], "path": d["path"]}, rig.status()["disc"]
    rig.ask("POST", f"{rig.at}/start", {"path": "/dev_hdd0/PS3ISO/a.iso"})
    rig.ps3.until(menu="game")
    rig.ask("POST", f"{rig.at}/close", {"id": None})
    rig.ask("POST", f"{rig.at}/disc", {"path": None})
    assert rig.status()["disc"]["what"] == "none"


def discs_it_does_not_like(rig):
    for name in ("refused", "unseen", "good"):
        rig.there(f"/dev_hdd0/PS3ISO/{name}.iso").write_bytes(ps3_menu.disc_image())
        if name != "good":
            rig.ps3.image(name, f"/dev_hdd0/PS3ISO/{name}.iso")
    rig.ps3.disc("in")  # somebody's own disc
    assert rig.status()["disc"]["what"] == "real"
    rig.refuses("did not take this disc image", "POST", f"{rig.at}/start", {"path": "/dev_hdd0/PS3ISO/refused.iso"})
    end = time.monotonic() + 5
    while rig.status()["disc"]["what"] != "real":  # it is back
        assert time.monotonic() < end, rig.ps3.state()
        time.sleep(0.05)
    rig.refuses("shows no disc", "POST", f"{rig.at}/disc", {"path": "/dev_hdd0/PS3ISO/unseen.iso"})
    rig.ask("POST", f"{rig.at}/disc", {"path": "/dev_hdd0/PS3ISO/good.iso"})
    assert rig.status()["disc"]["what"] == "ps3"
    rig.ps3.set("app_home", 0)
    game = rig.game("BLUS30000", "Paper Boats")
    rig.refuses("did not start it", "POST", f"{rig.at}/start", {"path": game})
    menu = rig.there("/dev_flash/vsh/resource/explore/xmb/category_game.xml")
    menu.parent.mkdir(parents=True)
    menu.write_text("seg_device")  # made up: only what the helper looks for in it
    rig.refuses("no item", "POST", f"{rig.at}/start", {"path": game})
    rig.ps3.set("starts", 0)
    rig.refuses("did not start it", "POST", f"{rig.at}/start", {"path": "/dev_hdd0/PS3ISO/good.iso"})
    rig.ask("POST", f"{rig.at}/disc", {"path": None})


def image_in_parts(rig):
    """To a USB drive that is pulled out in the middle and put in again."""
    image = rig.file("My Game.iso", ps3_menu.disc_image() + os.urandom(MB) * 40)
    rig.ps3.when_written(15 * MB, "unplug", "/dev_usb000/")
    id = rig.send(image, "/dev_usb000/PS3ISO", split=True, verify=True)
    end = time.monotonic() + 30
    while not rig.ps3.said("pulled out"):
        assert time.monotonic() < end
        time.sleep(0.05)
    time.sleep(0.5)
    rig.ps3.plug()
    rig.to_the_end(id)
    assert [p.name for p in rig.there("/dev_usb000/PS3ISO").iterdir()] == ["My Game.iso.0"]
    assert rig.there("/dev_usb000/PS3ISO/My Game.iso.0").read_bytes() == image.read_bytes()
    rig.ask("POST", f"{rig.at}/disc", {"path": "/dev_usb000/PS3ISO/My Game.iso.0"})
    rig.ask("POST", f"{rig.at}/disc", {"path": None})


def full_drive(rig):
    rig.ps3.fill_drive("dev_hdd0", 10 * MB)
    id = rig.send(rig.file("large.iso", ps3_menu.disc_image() + os.urandom(MB) * 30), "/dev_hdd0/PS3ISO")
    j = rig.over(id)
    assert j["status"] == "failed" and ("space" in j["message"] or "full" in j["message"]), j
    rig.ask("POST", f"/transfers/{id}/cancel")
    rig.until(id, lambda j: j["status"] == "cancelled")
    assert not list(rig.there("/dev_hdd0/PS3ISO").iterdir())


def save_put_back(cut_at, how):
    """The power goes at some moment: the PS3 always has a whole save, the old one or the new one. `None`: just when the
    two change places."""
    def scenario(rig):
        old = {"PARAM.SFO": ps3_menu.sfo(TITLE="Paper Boats", CATEGORY="SD", SAVEDATA_DIRECTORY="BLUS30000-SAVE"), "DATA": b"old" * 300_000}
        new = {"PARAM.SFO": old["PARAM.SFO"], "DATA": b"new" * 1_000_000, "MORE": b"n" * 100}
        there = rig.there(SAVE)
        there.mkdir()
        for name, data in old.items():
            (there / name).write_bytes(data)
        for name, data in new.items():
            rig.file(f"BLUS30000-SAVE/{name}", data)

        def whole(folder):
            files = {p.name: p.read_bytes() for p in folder.iterdir()} if folder.is_dir() else None
            return files in (old, new)
        aside = rig.there("/dev_hdd0/tmp/ps3upload/saves")
        rig.ps3.set("lost_writes", how)
        if cut_at:
            rig.ps3.when_written(cut_at, "power_cut", "/dev_hdd0/")
        rig.ask("POST", f"{rig.at}/saves/restore", {"source": str(rig.tmp / "src/BLUS30000-SAVE"), "user": "00000001"})
        id = rig.ask("GET", "/transfers")[0]["id"]
        if not cut_at:
            while not list(aside.glob("*")):
                assert rig.job(id)["status"] in ("queued", "running", "done")
            rig.ps3.power_cut()
        else:
            rig.ps3.until_off(8)
        assert whole(there) or any(whole(p) for p in aside.glob("*")), "no whole save is left"
        # What waits there for this restore is not offered for cleaning up.
        rig.ps3.start()
        found = [i["path"] for i in rig.ask("GET", f"{rig.at}/leftovers")]
        assert not any(i.startswith("/dev_hdd0/tmp/ps3upload/saves/") for i in found) or rig.job(id)["status"] == "done", found
        rig.to_the_end(id)
        assert {p.name: p.read_bytes() for p in there.iterdir()} == new
        assert [whole(p) for p in aside.glob("*")] == [True], "the old one was not kept"
    return scenario


def package_with_a_power_cut(rig):
    """A game that is sent whole while the power goes: right in the end, whatever the drive had lost."""
    data = os.urandom(MB) * 48
    app = rig.file("app/USRDIR/EBOOT.BIN", data).parent.parent
    rig.file("app/PARAM.SFO", ps3_menu.sfo(TITLE="A", CATEGORY="HG"))
    rig.ps3.set("flush_s", 100000)  # nothing is written by itself: the most is lost
    rig.ps3.when_written(30 * MB, "power_cut", "/dev_hdd0/game/")
    id = rig.send(app, "/dev_hdd0/game", verify=True)
    rig.ps3.until_off(30)
    time.sleep(0.3)
    rig.ps3.start()
    rig.to_the_end(id)
    assert rig.there("/dev_hdd0/game/app/USRDIR/EBOOT.BIN").read_bytes() == data
    assert not list(rig.ps3.folder.rglob("*.ps3up*"))


def finished_files_and_a_power_cut(rig):
    """Files that had arrived, and were not on the drive yet when the power went: nobody asked for the full check."""
    files = {f"{i:02}": os.urandom(MB) for i in range(40)}
    for name, data in files.items():
        rig.file(f"many/{name}", data)
    rig.ps3.set("flush_s", 100000)
    rig.ps3.when_written(25 * MB + 1000, "power_cut", "/dev_hdd0/packages/")
    id = rig.send(rig.tmp / "src/many", "/dev_hdd0/packages")
    rig.ps3.until_off(30)
    time.sleep(0.3)
    rig.ps3.start()
    rig.to_the_end(id)
    wrong = [name for name, data in files.items() if rig.there(f"/dev_hdd0/packages/many/{name}").read_bytes() != data]
    assert not wrong, f"{len(wrong)} files are damaged, and it says that all is done"


def tidying_up(rig):
    """Only what was chosen goes, also when the folder cannot be read well or a transfer needs one of them."""
    for name in ("a.pkg", "b.pkg", "note.txt"):
        rig.there(f"/dev_hdd0/packages/{name}").write_bytes(b"x" * 1000)
    id = rig.send(rig.file("c.iso", os.urandom(MB) * 200), "/dev_hdd0/packages")
    rig.until(id, lambda j: j["bytes_done"] > MB)
    rig.ask("POST", f"/transfers/{id}/pause")
    rig.until(id, lambda j: j["status"] in ("paused", "done"))
    found = {i["name"] for i in rig.ask("GET", f"{rig.at}/leftovers")}
    assert found == {"a.pkg", "b.pkg"}, found
    part = next(rig.there("/dev_hdd0/packages").glob("*.ps3up*"))
    rig.refuses("cannot be tidied up", "POST", f"{rig.at}/leftovers", {"paths": [f"/dev_hdd0/packages/{part.name}"]})
    rig.ask("POST", f"{rig.at}/leftovers", {"paths": ["/dev_hdd0/packages/a.pkg"]})
    assert {p.name for p in rig.there("/dev_hdd0/packages").iterdir()} == {"b.pkg", "note.txt", part.name}
    rig.to_the_end(id)


def backups_by_themselves(rig):
    """Not while a game runs; and a drive that cannot read a save to its end gives no backup of half of it."""
    save = rig.there(SAVE)
    save.mkdir()
    (save / "PARAM.SFO").write_bytes(ps3_menu.sfo(TITLE="Paper Boats", CATEGORY="SD"))
    (save / "DATA").write_bytes(b"d" * 5000)
    folder = rig.tmp / "backups"
    folder.mkdir()
    rig.ps3.press("BLUS30000", "Paper Boats")
    rig.ps3.until(menu="game")
    assert rig.ask("POST", f"{rig.at}/saves/auto", {"folder": str(folder)})["started"] == 0
    rig.ps3.quit()
    rig.ps3.until(menu="calm")
    while rig.ask("GET", f"{rig.at}/status")["running"]["state"] != "menu":  # the helper waits some seconds more
        time.sleep(0.2)
    rig.ps3.bad_folder(SAVE, 1)
    assert rig.ask("POST", f"{rig.at}/saves/auto", {"folder": str(folder)})["started"] == 1
    j = rig.over(rig.ask("GET", "/transfers")[0]["id"])
    assert j["status"] == "failed" and not list(folder.rglob("BLUS30000-SAVE/PARAM.SFO")), j
    rig.ps3.readable()
    # The same one goes on: no second one beside it.
    assert rig.ask("POST", f"{rig.at}/saves/auto", {"folder": str(folder)})["started"] == 1
    jobs = rig.ask("GET", "/transfers")
    assert len(jobs) == 1 and rig.over(jobs[0]["id"])["status"] == "done", jobs
    copy = next(folder.rglob("BLUS30000-SAVE/DATA"))
    assert copy.read_bytes() == b"d" * 5000
    assert rig.ask("POST", f"{rig.at}/saves/auto", {"folder": str(folder)})["started"] == 0


def the_picture_while_games_come_and_go(ps3):
    """The play plugin reads the video memory all the time; done at the wrong moment it froze the real PS3 (2026-12-24)."""
    pictures = refused = 0
    with socket.create_connection(("127.0.0.1", ps3.port), 10) as s:
        f = s.makefile("rb")
        assert f.readline().startswith(b"PS3Upload play "), "not the play plugin"

        def picture():
            s.sendall(b"SCREEN\n")
            words = f.readline().split()
            assert words[:1] == [b"SCREEN"], words
            if words[1] == b"0":
                return False
            while n := int.from_bytes(f.read(2), "big"):
                assert len(f.read(n)) == n
            return True
        assert picture(), "no picture of a calm menu"
        for n in range(4):
            ps3.press()
            while ps3.state()["menu"] != "game":
                pictures += picture()
            refused += not picture()
            time.sleep(0.05 * n)
            ps3.quit()
            while ps3.state()["menu"] != "calm":
                refused += not picture()
            end = time.monotonic() + 10
            while not picture():
                assert time.monotonic() < end, "the picture does not come back"
    assert pictures and refused, (pictures, refused)


SCENARIOS = {
    "a game starts and ends": a_game_starts_and_ends,
    "another game by now": another_game_by_now,
    "what runs is left alone": what_runs_is_left_alone,
    "disc images": disc_images,
    "discs it does not like": discs_it_does_not_like,
    "a disc image in parts, the drive pulled out": image_in_parts,
    "a full drive": full_drive,
    "a save put back, power cut early": save_put_back(500_000, "zeros"),
    "a save put back, power cut late": save_put_back(2_999_000, "short"),
    "a save put back, power cut at the end": save_put_back(3_000_120, "zeros"),
    "a save put back, power cut between the two": save_put_back(None, "short"),
    "a game sent, power cut": package_with_a_power_cut,
    "finished files, power cut": finished_files_and_a_power_cut,
    "tidying up": tidying_up,
    "backups by themselves": backups_by_themselves,
}
PICTURE = "the picture while games come and go"


def run_play(name, program):
    began, error = time.monotonic(), None
    with tempfile.TemporaryDirectory() as tmp:
        ps3 = ps3_menu.Menu(program, pathlib.Path(tmp) / "ps3", scale=0.1).start()
        try:
            the_picture_while_games_come_and_go(ps3)
        except Exception:
            error = traceback.format_exc(limit=-3)
        try:
            ps3.stop()
        except Exception:
            error = (error or "") + traceback.format_exc(limit=-1)
    return name, time.monotonic() - began, error


def run(name, program):
    began, rig, error = time.monotonic(), None, None
    with tempfile.TemporaryDirectory() as tmp:
        try:
            rig = Rig(tmp, program)
            SCENARIOS[name](rig)
        except Exception:
            error = traceback.format_exc(limit=-3)
            if rig and rig.ps3.frozen():
                error += f"\nA real PS3 would stand still now: {rig.ps3.frozen()}"
        if rig:
            try:
                rig.close(error is None)
            except Exception:
                error = traceback.format_exc(limit=-1)
    return name, time.monotonic() - began, error


def main():
    why = ps3_menu.missing()
    if why:
        print(f"left out: {why}")
        return 0
    names = sys.argv[1:] or [*SCENARIOS, PICTURE]
    bad = 0
    with tempfile.TemporaryDirectory() as tmp, concurrent.futures.ThreadPoolExecutor(6) as pool:
        builds = {p: pool.submit(ps3_menu.build, ROOT / "ps3", pathlib.Path(tmp) / p, p) for p in ("helper", "play")}
        helper, play = (b.result() for b in builds.values())
        for name, seconds, error in pool.map(lambda n: run_play(n, play) if n == PICTURE else run(n, helper), names):
            print(f"{'FAILED' if error else 'ok    '} {name} ({seconds:.0f} s)", flush=True)
            if error:
                bad += 1
                print("    " + error[-1800:].replace("\n", "\n    "))
    print(f"{len(names) - bad} of {len(names)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
