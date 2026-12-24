#!/usr/bin/env bash
# Puts a release's files into one folder, with SHA256SUMS, and writes its notes:
#   scripts/release/collect.sh <the run's artifacts> <folder> <notes.md>
set -euo pipefail

from="$1" to="$2" notes="$3"
v="$(tr -d '[:space:]' < VERSION)"
mkdir -p "$to"
cp LICENSE "$to/"
cp "$from/ps3/PS3Upload.pkg" "$to/PS3Upload-$v-ps3.pkg"
find "$from" -type f ! -path "$from/ps3/*" -exec cp {} "$to/" \;

missing=0
for name in mac-arm64.dmg mac-x64.dmg {linux-x64,linux-arm64}{.AppImage,.deb,.rpm,.zip} {win-x64,win-arm64}{-setup.exe,.zip}; do
  [ -s "$to/PS3Upload-$v-$name" ] || { echo "::error::PS3Upload-$v-$name is missing"; missing=1; }
done
[ "$missing" = 0 ]
for name in android.apk android-armv7.apk ios-unsigned.ipa; do
  [ -s "$to/PS3Upload-$v-$name" ] || echo "::warning::this release has no PS3Upload-$v-$name"
done

changes="$(awk -v v="$v" '$0 == "## " v { on = 1; next } /^## / { on = 0 } on' CHANGELOG.md)"
[ -n "${changes//[[:space:]]/}" ] || { echo "::error::CHANGELOG.md says nothing about $v"; exit 1; }
{
  sed "s/@V@/$v/g" << 'EOF'
| For | Download |
|---|---|
| **The PS3** (always needed) | `PS3Upload-@V@-ps3.pkg`: copy it to a FAT32 USB drive, install it on the PS3 and open it |
| Windows | `PS3Upload-@V@-win-x64-setup.exe` (ARM PCs: `win-arm64`; to run without installing: `.zip`) |
| Mac | `PS3Upload-@V@-mac-arm64.dmg` (Apple silicon) or `PS3Upload-@V@-mac-x64.dmg` (Intel) |
| Linux | `PS3Upload-@V@-linux-x64.AppImage`, `.deb` (Debian, Ubuntu) or `.rpm` (Fedora); ARM: `linux-arm64` |
| Android | `PS3Upload-@V@-android.apk` (older 32-bit phones: `android-armv7.apk`) |
| iPhone, iPad | `PS3Upload-@V@-ios-unsigned.ipa`, sideloaded with AltStore or SideStore |
| Without a window (advanced) | `ps3upload-engine-@V@-<system>`, used in a browser |

The apps are not signed by Apple or Microsoft: the [FAQ](https://github.com/phantomptr/ps3upload/blob/main/FAQ.md) says how to open them the first time. `SHA256SUMS` lists every file's checksum.
EOF
  echo "$changes"
} > "$notes"
(cd "$to" && sha256sum -- * > SHA256SUMS)
ls -la "$to"
