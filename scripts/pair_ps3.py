#!/usr/bin/env python3
"""Makes this computer a Remote Play device of the PS3, for when no PSP, Vita or phone was ever paired with it.

    python3 scripts/pair_ps3.py 192.168.1.50               only looks
    python3 scripts/pair_ps3.py 192.168.1.50 --pair        makes the device, then restarts the PS3
    python3 scripts/pair_ps3.py 192.168.1.50 --unpair 3    takes the one in place 3 away, then restarts the PS3

**Only with the owner at the PS3.** It writes one device into the PS3's settings file, after a copy to
/dev_hdd0/tmp/ps3upload on the PS3. Others did the same by hand on a PS3 with custom firmware; this script was never
tried on one. If the PS3 does not start any more: recovery menu (hold the power button until the second beep),
Restore Default Settings; games and saves stay.

Before: open PS3Upload on the PS3, and the Play page once ("Control only"), which starts the part that does this.
Nothing about the device is shown or kept here: the Play page reads it from the PS3.
"""
import argparse
import os
import socket
import sys


class Line:
    def __init__(self, host, port, hello):
        self.s = socket.create_connection((host, port), timeout=10)
        self.f = self.s.makefile("r", encoding="utf-8", errors="replace")
        self.hello = self.f.readline().strip()
        if not self.hello.startswith(hello):
            sys.exit(f"Port {port} is not PS3Upload: {self.hello[:60]!r}")

    def ask(self, what, wait=10):
        self.s.settimeout(wait)
        self.s.sendall(what.encode() + b"\r\n" if what.startswith("X") else what.encode() + b"\n")
        return self.f.readline().strip()

    def many(self, what):
        out = [self.ask(what)]
        while out[-1].split(" ")[0] not in ("END", "ERROR", ""):
            out.append(self.f.readline().strip())
        if out[-1] != "END":
            sys.exit(f"The PS3 says: {out[-1] or 'nothing'}")
        return out[:-1]


def main():
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("host")
    a.add_argument("--pair", action="store_true")
    a.add_argument("--unpair", type=int, metavar="PLACE")
    a.add_argument("--port", type=int, default=9140, help="the helper's; the other one is two above")
    a = a.parse_args()
    try:
        play = Line(a.host, a.port + 2, "PS3Upload play ")
    except OSError as e:
        sys.exit(f"The controller part does not run on the PS3 ({e}). Open the Play page once, Control only, and stop it again.")
    slots = play.many("SLOTS")
    print("\n".join(slots))
    if a.pair:
        if not any(s.endswith(" free") for s in slots):
            sys.exit("No free place: this PS3 has no entries for a device yet. Nothing was changed.")
        mac = bytes([0x02]) + os.urandom(5)
        done = play.ask(f"PAIR {mac.hex()} {os.urandom(16).hex()} {os.urandom(16).hex()}", 45)
    elif a.unpair:
        mine = [d.split() for d in play.many("PAIRED") if d.split()[1] == str(a.unpair)]
        if not mine:
            sys.exit("No device in that place. Nothing was changed.")
        done = play.ask(f"UNPAIR {a.unpair} {mine[0][4]}", 45)
    else:
        return print("Only looked. Nothing was changed.")
    print(done)
    if not done.startswith("DONE "):
        sys.exit(1)
    # At once, and past the XMB: it could write its own settings back.
    helper = Line(a.host, a.port, "220")
    helper.ask("USER x")
    helper.ask("PASS x")
    print("Restarting the PS3:", helper.ask("XPOWER restart"))
    return None


if __name__ == "__main__":
    main()
