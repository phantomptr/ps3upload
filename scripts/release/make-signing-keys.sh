#!/usr/bin/env bash
#
# Makes PS3Upload's own signing keys and gives them to GitHub. The owner runs this ONCE, on their Mac:
#
#   scripts/release/make-signing-keys.sh
#
#   Mac      a self-made certificate (CN "PS3Upload", 20 years). Signed with the same one every time, an update is
#            the same app to macOS, and the folders people allowed stay allowed. Nothing to pay, no Apple account;
#            macOS still warns the first time the app is opened.
#   Android  a key. Android only installs an update that is signed with the same one.
#
# Both files go to ~/ps3upload-signing, and their passwords into this Mac's keychain ("PS3Upload Mac signing" and
# "PS3Upload Android signing" in Keychain Access); no password is printed. Back both up: a lost Android key means
# that everybody has to uninstall the app before the next version. A key that is already on GitHub is left alone.
#
# DRY_RUN=1 makes and checks both in a temporary folder, and changes nothing else.
#
# Needs: openssl, keytool (any Java), gh (logged in, admin on the repository), macOS's security and codesign.

set -euo pipefail

REPO=phantomptr/ps3upload
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# macOS's own base64: a Homebrew one may be first on PATH and write CRLF line breaks.
B64=/usr/bin/base64
DRY_RUN="${DRY_RUN:-0}"

die() { echo "error: $*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die "run this on a Mac"
for tool in openssl keytool security; do command -v "$tool" >/dev/null || die "$tool is missing"; done
keytool -help >/dev/null 2>&1 || die "keytool does not run: install Java (brew install openjdk)"

umask 077
work="$(mktemp -d "${TMPDIR:-/tmp}/ps3upload-keys.XXXXXX")"
trap 'rm -rf "$work"' EXIT

if [ "$DRY_RUN" = 1 ]; then
  out="$work/out"
  have=""
else
  command -v gh >/dev/null || die "gh is missing (brew install gh, then gh auth login)"
  out="$HOME/ps3upload-signing"
  have="$(gh secret list -R "$REPO" | cut -f1)" || die "gh cannot read the secrets of $REPO (gh auth login)"
fi
mkdir -p "$out"

on_github() { grep -qx "$1" <<<"$have"; }
password() {
  local p
  p="$(openssl rand -base64 33 | tr -d '/+=\n')"
  [ "${#p}" -ge 24 ] || die "could not make a password"
  printf '%s' "$p"
}
one_line() { "$B64" -i "$1" | tr -d '\r\n'; }
# keep <keychain name> <password>
keep() {
  [ "$DRY_RUN" = 1 ] && return
  security add-generic-password -a ps3upload -s "$1" -w "$2" || die "the password could not be put into the keychain; nothing was sent to GitHub"
}
# secret <name>, the value on standard input
secret() {
  if [ "$DRY_RUN" = 1 ]; then cat >/dev/null; echo "  would set $1"; else gh secret set "$1" -R "$REPO"; fi
}

if on_github MACOS_SIGNING_P12_BASE64; then
  echo "Mac: the certificate is on GitHub already."
else
  [ ! -e "$out/mac.p12" ] || die "$out/mac.p12 exists, but GitHub does not have it. Do not make a second one: RELEASING.md, \"The signing keys\"."
  echo "Mac: making the certificate..."
  cat >"$work/cert.cnf" <<'CNF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = v3

[dn]
CN = PS3Upload

[v3]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
CNF
  openssl req -x509 -newkey rsa:3072 -sha256 -days 7305 -nodes \
    -config "$work/cert.cnf" -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null || die "openssl could not make the certificate"
  pass="$(password)"
  # The form that macOS's security tool imports, from LibreSSL and OpenSSL 3 alike.
  P12_PASS="$pass" openssl pkcs12 -export -name PS3Upload -inkey "$work/key.pem" -in "$work/cert.pem" \
    -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1 -passout env:P12_PASS -out "$work/mac.p12" \
    || die "openssl could not write the .p12"
  # What publish.yml does with it, in a keychain of its own that is removed right after: sign something and check it.
  (
    export MACOS_SIGNING_P12_PASSWORD="$pass" MACOS_SIGNING_SEARCH_LIST=0 RUNNER_TEMP="$work" GITHUB_ENV="$work/env"
    MACOS_SIGNING_P12_BASE64="$(one_line "$work/mac.p12")"
    export MACOS_SIGNING_P12_BASE64
    trap '"$HERE/macos-sign.sh" cleanup' EXIT
    "$HERE/macos-sign.sh" setup
    MACOS_SIGNING_IDENTITY="$(sed -n 's/^MACOS_SIGNING_IDENTITY=//p' "$work/env")"
    MACOS_SIGNING_KEYCHAIN="$(sed -n 's/^MACOS_SIGNING_KEYCHAIN=//p' "$work/env")"
    export MACOS_SIGNING_IDENTITY MACOS_SIGNING_KEYCHAIN
    cp /usr/bin/true "$work/try"
    "$HERE/macos-sign.sh" binary "$work/try" com.phantomptr.ps3upload.try
  ) || die "macOS cannot sign with the certificate; nothing was saved"
  keep "PS3Upload Mac signing" "$pass"
  cp "$work/mac.p12" "$out/mac.p12"
  one_line "$out/mac.p12" | secret MACOS_SIGNING_P12_BASE64
  printf '%s' "$pass" | secret MACOS_SIGNING_P12_PASSWORD
  echo "Mac: done."
fi

if on_github ANDROID_KEYSTORE_BASE64; then
  echo "Android: the key is on GitHub already."
else
  [ ! -e "$out/android.jks" ] || die "$out/android.jks exists, but GitHub does not have it. Do not make a second one: RELEASING.md, \"The signing keys\"."
  echo "Android: making the key..."
  pass="$(password)"
  KS_PASS="$pass" keytool -genkeypair -keystore "$work/android.jks" -storetype PKCS12 -alias ps3upload \
    -keyalg RSA -keysize 4096 -validity 10950 -storepass:env KS_PASS -dname "CN=PS3Upload, O=phantomptr" 2>/dev/null \
    || die "keytool could not make the key"
  KS_PASS="$pass" keytool -list -keystore "$work/android.jks" -alias ps3upload -storepass:env KS_PASS >/dev/null \
    || die "keytool cannot read the key it made; nothing was saved"
  keep "PS3Upload Android signing" "$pass"
  cp "$work/android.jks" "$out/android.jks"
  one_line "$out/android.jks" | secret ANDROID_KEYSTORE_BASE64
  printf '%s' "$pass" | secret ANDROID_KEYSTORE_PASSWORD
  printf '%s' "$pass" | secret ANDROID_KEY_PASSWORD
  printf '%s' ps3upload | secret ANDROID_KEY_ALIAS
  echo "Android: done."
fi

[ "$DRY_RUN" = 1 ] && { echo "A dry run: both keys work and nothing was kept."; exit 0; }
cat <<TXT

The keys are in $out, their passwords in Keychain Access (search for "PS3Upload").
Put both files and both passwords into your password manager now.
TXT
