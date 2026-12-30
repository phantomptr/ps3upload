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
# The source that AltStore and SideStore read; without an iPhone app the last release's goes along.
curl -fsSL --retry 3 --max-time 60 -o "$from/previous-altstore.json" \
  https://github.com/phantomptr/ps3upload/releases/latest/download/altstore.json || echo "no source of an earlier release"
printf '%s\n' "$changes" > "$from/changes.md"
python3 -I scripts/release/gen-altstore-source.py --ipa "$to/PS3Upload-$v-ios-unsigned.ipa" --tag "v$v" \
  --repo phantomptr/ps3upload --notes "$from/changes.md" --previous "$from/previous-altstore.json" --out "$to/altstore.json"
scripts/release/gen-latest.py "$to" "$v" "$from/changes.md"
# Installed apps believe the list from SourceForge only with this signature. Nothing may change the list after it.
"${TAURI:-client/node_modules/.bin/tauri}" signer sign --app-version "$v" "$to/latest.json" >/dev/null
node scripts/release/verify-list.mjs "$to/latest.json" "$to/latest.json.sig" "$v"

missing=0
while read -r name; do
  [ "$name" = SHA256SUMS ] || [ -s "$to/$name" ] || { echo "::error::$name is missing"; missing=1; }
done < <(scripts/release/expected-assets.sh "$v")
[ "$missing" = 0 ]
while read -r name; do
  [ "$name" = altstore.json ] || [ -s "$to/$name" ] || echo "::warning::this release has no $name"
done < <(scripts/release/expected-assets.sh --optional "$v")
(cd "$to" && sha256sum -- * > SHA256SUMS)
ls -la "$to"
