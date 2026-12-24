#!/usr/bin/env bash
# Installs the open PS3 SDK (github.com/ps3dev/ps3dev: compiler, PSL1GHT, libraries) on macOS or
# x86-64 Linux, next to the PS4 and PS5 SDKs. Needed only for programs that run on the PS3 (ps3/);
# the app itself does not use it.
#
#   scripts/install-ps3-sdk.sh                     # /opt/ps3dev if it can be written, else ~/opt/ps3dev
#   PS3_SDK_DIR=/some/dir scripts/install-ps3-sdk.sh        # somewhere else
#   PS3_SDK_ARCHIVE=file.tar.gz scripts/install-ps3-sdk.sh  # a download that is here already
#
# The build is pinned with its SHA-256; anything else is refused. To move to a newer one, change
# the version and the three checksums (they are on the release's page).
set -euo pipefail

version=nightly-2026-12-18
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) file=ps3dev-macos-ARM64.tar.gz
    sha256=0767dd6bc9ea2a426716928b6db678d2dcfa851c6257f38f04392f510dc3a6a0 ;;
  Darwin-x86_64) file=ps3dev-macos-X64.tar.gz
    sha256=84ad62b4f95940471938405f0bc021967c6b71659b84d4950fde4df7dce4b40b ;;
  Linux-x86_64) file=ps3dev-linux-X64.tar.gz
    sha256=3bba4b949e1c01f6bda368faab309045af54799ee971e955f81dc5d0a3faa929 ;;
  *) echo "install-ps3-sdk: there is no ready-made SDK for this computer" >&2; exit 1 ;;
esac

if [ -n "${PS3_SDK_DIR:-}" ]; then dest="$PS3_SDK_DIR"
elif [ -w /opt ] || [ -w /opt/ps3dev ]; then dest=/opt/ps3dev
else dest="$HOME/opt/ps3dev"; fi
# An install replaces the whole folder: never one that holds something else.
if [ -e "$dest" ] && [ ! -f "$dest/ppu_rules" ] && [ -n "$(ls -A "$dest")" ]; then
  echo "install-ps3-sdk: $dest is not empty and is not the SDK, so it is not replaced: pick another folder in PS3_SDK_DIR" >&2
  exit 1
fi

# On the same drive as the target, so that the last step only renames. /opt itself belongs to root:
# then the work is done inside the SDK's folder, and its contents are exchanged.
parent="$(dirname "$dest")"
mkdir -p "$parent"
inside=0
if [ ! -w "$parent" ]; then inside=1; parent="$dest"; fi
work="$(mktemp -d "$parent/.ps3dev-install.XXXXXX")"
trap 'rm -rf "$work"' EXIT
archive="${PS3_SDK_ARCHIVE:-}"
if [ -z "$archive" ]; then
  archive="$work/$file"
  echo "downloading $file ($version)"
  curl -fSL --progress-bar -o "$archive" "https://github.com/ps3dev/ps3dev/releases/download/$version/$file"
fi
if command -v sha256sum >/dev/null; then got="$(sha256sum "$archive")"; else got="$(shasum -a 256 "$archive")"; fi
got="${got%% *}"
if [ "$got" != "$sha256" ]; then
  echo "install-ps3-sdk: the download's checksum is $got, not $sha256: not installed" >&2
  exit 1
fi
tar -xzf "$archive" -C "$work"
echo "$version" > "$work/ps3dev/.ps3upload-version"
if [ "$inside" = 1 ]; then
  mkdir "$work/old"
  find "$dest" -mindepth 1 -maxdepth 1 ! -path "$work" -exec mv {} "$work/old/" \;
  find "$work/ps3dev" -mindepth 1 -maxdepth 1 -exec mv {} "$dest/" \;
else
  if [ -e "$dest" ]; then mv "$dest" "$work/old"; fi
  mv "$work/ps3dev" "$dest"
fi

"$dest/ppu/bin/ppu-gcc" --version | head -1
cat <<END
Installed in $dest. For your shell:
  export PS3DEV=$dest
  export PSL1GHT=\$PS3DEV
  export PATH="\$PATH:\$PS3DEV/bin:\$PS3DEV/ppu/bin:\$PS3DEV/spu/bin"
END
