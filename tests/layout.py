#!/usr/bin/env python3
"""Opens every screen in several sizes and languages, and tells what is cut off or outside of the window.

    make -C ps3 && (cd client && npm run build) && (cd engine && cargo build) && python3 tests/layout.py [LANGUAGES] [FOLDER]

LANGUAGES: de,ru,ar,fr,ja when nothing is said. FOLDER: also keeps a picture of each there. With the games of the website's
pictures (scripts/site-shots.py says what it needs), about a minute. Run it after changing how a screen is laid out.
"""
import importlib.util
import os
import pathlib
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
LANGUAGES, FOLDER = (sys.argv[1:] + ["de,ru,ar,fr,ja", ""][len(sys.argv) - 1:])[:2]
sys.argv = sys.argv[:1]
spec = importlib.util.spec_from_file_location("site_shots", ROOT / "scripts/site-shots.py")
shots = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shots)


class Layout(shots.pretend.test_play.Whole):
    test_controller = test_picture = None

    def test_layout(self):
        ps3 = self.root / "ps3"
        shots.fill(ps3 / "dev_hdd0")
        (ps3 / "dev_usb000").mkdir()
        (ps3 / "dev_flash2/etc/xRegistry.sys").write_bytes(shots.pretend.settings_file([shots.pretend.ME]))
        if FOLDER:
            pathlib.Path(FOLDER).mkdir(parents=True, exist_ok=True)
        env = {**os.environ, "NODE_PATH": str(shots.PS5 / "client/node_modules")}
        code = subprocess.run(["node", str(ROOT / "tests/layout.cjs"), f"http://127.0.0.1:{self.port}/", FOLDER, LANGUAGES], env=env, timeout=400).returncode
        self.assertEqual(code, 0, "something does not fit, see above")


if __name__ == "__main__":
    unittest.main(argv=["layout", "Layout.test_layout"])
