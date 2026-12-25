#!/usr/bin/env python3
"""Writes latest.json, which installed apps read to update themselves, from the .sig files beside a release's files:

    gen-latest.py <folder with the release's files> <X.Y.Z> <notes.md>

Removes the .sig files: latest.json carries what is in them. Fails when a file that updates use has none.
"""
import datetime
import json
import pathlib
import sys

# How the app names itself (its system, its processor, how it was installed): the file that replaces it.
FILES = {}
for cpu, ours, mac in (("x86_64", "x64", "x64"), ("aarch64", "arm64", "arm64")):
    FILES[f"darwin-{cpu}"] = FILES[f"darwin-{cpu}-app"] = f"mac-{mac}.app.tar.gz"
    FILES[f"windows-{cpu}"] = FILES[f"windows-{cpu}-nsis"] = f"win-{ours}-setup.exe"
    FILES[f"linux-{cpu}"] = FILES[f"linux-{cpu}-appimage"] = f"linux-{ours}.AppImage"
    FILES[f"linux-{cpu}-deb"] = f"linux-{ours}.deb"
    FILES[f"linux-{cpu}-rpm"] = f"linux-{ours}.rpm"


def main(folder, version, notes):
    folder = pathlib.Path(folder)
    platforms, missing = {}, set()
    for platform, end in sorted(FILES.items()):
        file = folder / f"PS3Upload-{version}-{end}"
        sig = file.with_name(file.name + ".sig")
        if not file.is_file() or not sig.is_file() or not sig.read_text().strip():
            missing.add(file.name)
            continue
        url = f"https://github.com/phantomptr/ps3upload/releases/download/v{version}/{file.name}"
        platforms[platform] = {"url": url, "signature": sig.read_text().strip()}
    if missing:
        sys.exit("::error::not signed for updates (TAURI_SIGNING_PRIVATE_KEY): " + ", ".join(sorted(missing)))
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    latest = {"version": version, "notes": pathlib.Path(notes).read_text().strip(), "pub_date": now, "platforms": platforms}
    (folder / "latest.json").write_text(json.dumps(latest, indent=1, ensure_ascii=False) + "\n")
    for sig in folder.glob("*.sig"):
        sig.unlink()


if __name__ == "__main__":
    main(*sys.argv[1:])
