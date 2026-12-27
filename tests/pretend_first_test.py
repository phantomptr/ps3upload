#!/usr/bin/env python3
"""The guided test on a real PS3 (scripts/first_test.py --all), rehearsed against console-testbed's PS3 menu and Remote Play.

    make -C ps3 && (cd engine && cargo build) && python3 tests/pretend_first_test.py [-v]

About a minute, most of it the engine leaving a PS3 alone that restarts. Run it after changing first_test.py. Nothing here
reaches a real console.
"""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time

from pretend_menu import ENGINE, ROOT, SAVE, Rig, ps3_menu  # puts the test bed on the path
from pretend_play import MASKS, ME  # and this one ps3/test
import test_play
from consoles.ps3_play import RemotePlay, settings_file


def the_first_test(rig, keep):
    """scripts/first_test.py --all, from the first question to the last, with a pretend owner: on the real PS3 there is
    one evening for it. The menu, the play plugin and Remote Play are three programs here."""
    for file, data in (("dev_flash2/etc/xRegistry.sys", settings_file([ME])),
                       ("dev_flash/data/cert/CA05.cer", b"made up" + (ROOT / "engine/crates/ps3upload-engine/src/sony-root-05.rsa").read_bytes()),
                       ("dev_hdd0/game/PSUP00001/USRDIR/loader.sprx", (ROOT / "ps3/dist/loader.sprx").read_bytes())):
        rig.there(file).parent.mkdir(parents=True, exist_ok=True)
        rig.there(file).write_bytes(data)
    rig.game("BLUS30000", "Paper Boats")
    rig.game("BLES01976", "Must not be started")
    save = rig.there(SAVE)
    save.mkdir()
    (save / "PARAM.SFO").write_bytes(ps3_menu.sfo(TITLE="Paper Boats", CATEGORY="SD", SAVEDATA_DIRECTORY="BLUS30000-SAVE"))
    (save / "DATA").write_bytes(b"d" * 5000)
    test_play.compile_host("play", rig.tmp / "play")
    remote = RemotePlay([ME], rig.ps3.port + 3, masks=MASKS).start()
    over, plays, restarts = threading.Event(), [], []

    def the_ps3():
        """Starts the play plugin when the helper loads it, and everything again after a restart."""
        while not over.is_set():
            if not plays and rig.ps3.said("LOAD") and any("play.sprx" in line for line in rig.ps3.log()):
                env = {**os.environ, "FAKE_ROOT": str(rig.ps3.folder), "FAKE_PORT": str(rig.ps3.port + 2), "FAKE_SCREEN": "1280 720 5120 4096"}
                plays.append(subprocess.Popen([rig.tmp / "play"], env=env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            if not restarts and rig.ps3.said("POWER 0x8201"):
                restarts.append(time.monotonic())
                rig.ps3.kill()
                time.sleep(1)
                rig.ps3.start()
            time.sleep(0.02)
    ps3 = threading.Thread(target=the_ps3)
    ps3.start()
    kept = None
    try:
        # Is all so, the message, Remote Play, the game's number, its title is there, look, X, the save, installs, seen, the fan, no
        # restart with it, restart, goes on. The pretend PS3 does not say its time zone, so the clock is only read.
        said = ["y", "y", "y", "1", "", "", "y", "y", "y", "y", "y", "n", "y", keep]
        test = subprocess.run([sys.executable, str(ROOT / "scripts/first_test.py"), "--all", "--port", str(rig.port), "--mb", "2", "--hold", "0.05", "--helper-port", str(rig.ps3.port)],
                              input="\n".join(said) + "\n", capture_output=True, text=True, timeout=150, env={**os.environ, "ENGINE": ENGINE})
        kept = next((line.split(": ", 1)[1] for line in test.stdout.splitlines() if line.startswith("What came out: ")), None)
        assert test.returncode == 0 and kept, test.stdout[-3500:] + test.stderr[-1500:]
        print(test.stdout if "-v" in sys.argv else "", end="")
        lines = pathlib.Path(kept).read_text()
        assert "Paper Boats" not in lines and "BLES01976" not in test.stdout, "a name in what is kept, or the one that must not be started"
        assert "ok     Smart cooling" in lines and "ok     the fan is the PS3's again" in lines, lines[-3500:]
        assert len(restarts) == 1 and (save / "DATA").read_bytes() == b"d" * 5000
        assert [pad for pad in remote.pads if pad["buttons"] == (0, 0x40)], "no X"
        assert rig.status()["starts_with_ps3"] is (keep == "y")
    finally:
        over.set()
        ps3.join()
        remote.stop()
        for p in plays:
            p.kill()
            p.wait()
            p.stdin.close()
        if kept:
            shutil.rmtree(pathlib.Path(kept).with_suffix(""), ignore_errors=True)
            pathlib.Path(kept).unlink()


def main():
    why = ps3_menu.missing()
    if why:
        print(f"left out: {why}")
        return
    with tempfile.TemporaryDirectory() as tmp:
        program = ps3_menu.build(ROOT / "ps3", pathlib.Path(tmp) / "helper")
        rig = Rig(tmp, program)
        well = False
        try:
            the_first_test(rig, "n")
            well = True
        finally:
            rig.close(well)
    print("ok     the guided test, from the first question to the last")


if __name__ == "__main__":
    main()
