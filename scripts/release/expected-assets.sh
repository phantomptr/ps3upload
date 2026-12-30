#!/usr/bin/env bash
# The files of a release, one name per line: collect.sh and verify-release.sh both go by this list.
#   scripts/release/expected-assets.sh 0.1.0              every release has these
#   scripts/release/expected-assets.sh --optional 0.1.0   the phone apps, which a release may lack
set -euo pipefail

optional=0
if [ "${1:-}" = --optional ]; then optional=1; shift; fi
v="${1:?usage: $0 [--optional] X.Y.Z}"
if [ "$optional" = 1 ]; then
  printf '%s\n' "PS3Upload-$v-android.apk" "PS3Upload-$v-android-armv7.apk" "PS3Upload-$v-ios-unsigned.ipa" altstore.json
  exit
fi
printf '%s\n' LICENSE SHA256SUMS latest.json latest.json.sig "PS3Upload-$v-mac-"{arm64,x64}.app.tar.gz "PS3Upload-$v-ps3.pkg" "PS3Upload-$v-mac-"{arm64,x64}.dmg \
  "PS3Upload-$v-linux-"{x64,arm64}{.AppImage,.deb,.rpm,.zip} "PS3Upload-$v-win-"{x64,arm64}{-setup.exe,.zip} \
  "ps3upload-engine-$v-"{mac,linux}-{arm64,x64} "ps3upload-engine-$v-win-"{x64,arm64}.exe
