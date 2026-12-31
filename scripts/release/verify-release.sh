#!/usr/bin/env bash
# Checks a release on GitHub: it is the latest one, every file is there, matches SHA256SUMS and was built by GitHub.
#   scripts/release/verify-release.sh v0.1.0
# The checks download the PS3's package and the lists only; SHA256SUMS has to name the others.
# Something wrong with it: a new version. There are no pre-releases (owner, 2026-12-31).
set -euo pipefail

tag="${1:-}"
if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 vX.Y.Z" >&2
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
[ "$(jq -r .isPrerelease <<<"$json")" = false ] || fail "it is a pre-release"
latest="$(gh release list -R "$repo" --exclude-drafts --json tagName,isLatest --jq '.[] | select(.isLatest) | .tagName')"
[ "$latest" = "$tag" ] || fail "the latest release is ${latest:-none}"
names="$(jq -r '.assets[] | select(.size > 0) | .name' <<<"$json")"
expected="$("$here/expected-assets.sh" "$v")"
optional="$("$here/expected-assets.sh" --optional "$v")"

while read -r name; do
  grep -qxF -- "$name" <<<"$names" || fail "missing or empty: $name"
done <<<"$expected"
while read -r name; do
  if ! grep -qxF -- "$name" <<<"$names"; then
    # The iPhone source is read from the latest release: without the file its readers get an error.
    if [ "$name" = altstore.json ]; then fail "missing: $name"; else echo "note  no $name"; fi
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
