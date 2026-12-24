#!/usr/bin/env python3
"""The play plugin's source on this computer: python3 ps3/test/test_play.py (needs only a C compiler)."""
import os
import pathlib
import socket
import subprocess
import tempfile
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent


class Play(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        subprocess.run([os.environ.get("CC", "cc"), "-g", "-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined", f"-I{HERE}/shim", f"-I{HERE}/../common",
                        str(HERE / "../play/source/main.c"), str(HERE / "play_host.c"), "-o", f"{t.name}/play", "-lpthread"], check=True)
        self.p = subprocess.Popen([f"{t.name}/play"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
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

    def test_rubbish(self):
        s, f = self.connect()
        s.sendall(b"\0" * 2000 + b"x" * 3000)
        f.close()
        s.close()
        self.connect()


if __name__ == "__main__":
    unittest.main()
