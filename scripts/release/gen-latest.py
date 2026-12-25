#!/usr/bin/env python3
"""Writes latest.json, which installed apps read to update themselves, from the .sig files beside a release's files:

    gen-latest.py <folder with the release's files> <X.Y.Z> <notes.md>

Removes the .sig files: latest.json carries what is in them. Fails when a file that updates use has none, or one that
installed apps would refuse: made with another key than theirs (client/src-tauri/tauri.conf.json) or for another version.
"""
import base64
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


CONFIG = pathlib.Path(__file__).resolve().parents[2] / "client/src-tauri/tauri.conf.json"


def lines(encoded):
    return base64.b64decode(encoded).decode().splitlines()


def key_of(line):
    """Two bytes for the kind, then eight that name the key, in a public key and in a signature alike."""
    return base64.b64decode(line)[2:10]


def wrong(signature, version):
    """Why an installed app would refuse this signature."""
    try:
        ours = key_of(lines(json.loads(CONFIG.read_text())["plugins"]["updater"]["pubkey"])[1])
        text = lines(signature)
        if len(ours) != 8 or key_of(text[1]) != ours:
            return "signed with another key than the app's"
        if f"version:{version}" not in text[2].removeprefix("trusted comment: ").split("\t"):
            return f"not signed for {version}"
    except (ValueError, IndexError, KeyError) as e:
        return f"not a signature ({e!r})"
    return None


def main(folder, version, notes):
    folder = pathlib.Path(folder)
    platforms, missing = {}, set()
    for platform, end in sorted(FILES.items()):
        file = folder / f"PS3Upload-{version}-{end}"
        sig = file.with_name(file.name + ".sig")
        if not file.is_file() or not sig.is_file() or not sig.read_text().strip():
            missing.add(file.name)
            continue
        why = wrong(sig.read_text(), version)
        if why:
            sys.exit(f"::error::{file.name}: {why}")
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
