#!/usr/bin/env python3
"""Copies the version in VERSION into every other file that carries it. --check only looks (CI does)."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION = (ROOT / "VERSION").read_text().strip()
OURS = ("ps3upload-core", "ps3upload-engine", "ps3upload-fake", "ps3upload-desktop")


def toml(text):
    return re.sub(r'(?m)^version = "[^"]*"', f'version = "{VERSION}"', text, count=1)


def cargo_lock(text):
    return re.sub(r'(name = "(?:%s)"\nversion = )"[^"]*"' % "|".join(OURS), rf'\g<1>"{VERSION}"', text)


def npm(text):
    data = json.loads(text)
    data["version"] = VERSION
    if "packages" in data:
        data["packages"][""]["version"] = VERSION
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


FILES = {
    "engine/Cargo.toml": toml,
    "engine/Cargo.lock": cargo_lock,
    "client/src-tauri/Cargo.toml": toml,
    "client/src-tauri/Cargo.lock": cargo_lock,
    "client/package.json": npm,
    "client/package-lock.json": npm,
}


def main():
    if not re.fullmatch(r"\d+\.\d+\.\d+", VERSION):
        sys.exit(f"VERSION is not X.Y.Z: {VERSION!r}")
    old = []
    for name, change in FILES.items():
        path = ROOT / name
        text = path.read_text(encoding="utf-8")
        new = change(text)
        if new != text:
            old.append(name)
            if "--check" not in sys.argv:
                path.write_text(new, encoding="utf-8")
    if old and "--check" in sys.argv:
        sys.exit(f"Not {VERSION}: {', '.join(old)}. Run scripts/update-version.py")
    print(f"{VERSION}: " + (", ".join(old) or "every file has it"))


if __name__ == "__main__":
    main()
