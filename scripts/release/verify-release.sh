#!/usr/bin/env bash
# Checks a release on GitHub, and makes it the latest one when asked:
#   scripts/release/verify-release.sh v0.1.0             every file is there, matches SHA256SUMS and was built by GitHub
#   scripts/release/verify-release.sh v0.1.0 --promote   the same, then no pre-release any more
# The checks download the PS3's package and the lists only; SHA256SUMS has to name the others.
# Promote after trying the release on a real PS3, and only when the owner says so.
set -euo pipefail

tag="${1:-}" promote="${2:-}"
if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ -n "$promote" ] && [ "$promote" != --promote ]; then
  echo "usage: $0 vX.Y.Z [--promote]" >&2
  exit 2
fi
repo="${GITHUB_REPOSITORY:-phantomptr/ps3upload}" v="${tag#v}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ps3upload-release.XXXXXX")"
trap 'rm -rf "$work"' EXIT
bad=0
fail() { echo "FAIL  $*"; bad=1; }

json="$(gh release view "$tag" -R "$repo" --json isDraft,isPrerelease,url,assets)"
[ "$(jq -r .isDraft <<<"$json")" = false ] || fail "it is a draft"
names="$(jq -r '.assets[] | select(.size > 0) | .name' <<<"$json")"
expected="$("$here/expected-assets.sh" "$v")"
optional="$("$here/expected-assets.sh" --optional "$v")"

while read -r name; do
  grep -qxF -- "$name" <<<"$names" || fail "missing or empty: $name"
done <<<"$expected"
while read -r name; do
  if ! grep -qxF -- "$name" <<<"$names"; then
    # The iPhone source is read from the latest release: without the file its readers get an error.
    if [ "$name" = altstore.json ] && [ -n "$promote" ]; then fail "missing: $name"; else echo "note  no $name"; fi
  fi
done <<<"$optional"
while read -r name; do
  printf '%s\n%s\n' "$expected" "$optional" | grep -xF -- "$name" >/dev/null || fail "not one of ours: $name"
done <<<"$names"

pkg="PS3Upload-$v-ps3.pkg"
if [ "$bad" = 0 ]; then
  gh release download "$tag" -R "$repo" --dir "$work" --pattern SHA256SUMS --pattern latest.json --pattern latest.json.sig --pattern "$pkg"
  while read -r name; do
    [ "$name" = SHA256SUMS ] || awk '{ print $2 }' "$work/SHA256SUMS" | grep -xF -- "$name" >/dev/null || fail "SHA256SUMS does not name $name"
  done <<<"$names"
  (cd "$work" && grep -F "  $pkg" SHA256SUMS | shasum -a 256 -c - >/dev/null) || fail "$pkg does not match SHA256SUMS"
  jq -e --arg v "$v" '.version == $v and (.platforms | length) == 16' "$work/latest.json" >/dev/null || fail "latest.json is not for $v"
  node "$here/verify-list.mjs" "$work/latest.json" "$work/latest.json.sig" "$v" >/dev/null || fail "installed apps would not believe latest.json from SourceForge"
  gh attestation verify "$work/$pkg" -R "$repo" >/dev/null || fail "$pkg has no record that GitHub built it"
fi

echo "$tag: $(grep -c . <<<"$names") files, $(jq -r .url <<<"$json")"
[ "$bad" = 0 ] || exit 1
echo "complete"

if [ -n "$promote" ]; then
  latest="$(gh release list -R "$repo" --exclude-pre-releases --exclude-drafts --json tagName,isLatest --jq '.[] | select(.isLatest) | .tagName')"
  if [ -n "$latest" ] && [ "$(printf '%s\n%s\n' "${latest#v}" "$v" | sort -V | tail -1)" != "$v" ]; then
    echo "$tag is older than the latest release, $latest: not promoted" >&2
    exit 1
  fi
  gh release edit "$tag" -R "$repo" --prerelease=false --latest
  echo "$tag is the latest release now"
fi
