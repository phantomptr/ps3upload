#!/usr/bin/env bash
# Starts a built image and checks what somebody running it meets first: scripts/docker-smoke.sh <image>
# SMOKE_PORT: the port here (19523). SMOKE_EXPECT_PS3=1: the programs for the PS3 must be inside.
set -euo pipefail

image="$1"
name="ps3upload-smoke-$$"
port="${SMOKE_PORT:-19523}"
base="http://127.0.0.1:$port"
answer="$(mktemp)"
ok=0

cleanup() {
  [ "$ok" = 1 ] || docker logs "$name" 2>&1 | tail -40 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -f "$answer"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
up() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" -p "$port:19510" "$@" "$image" >/dev/null
  for _ in $(seq 1 30); do
    curl -sS -m 2 -o /dev/null "$base/api/version" 2>/dev/null && return 0
    sleep 1
  done
  fail "it never answered on port $port"
}
# get <expected code> <what is wrong otherwise> <curl arguments>
get() {
  local want="$1" why="$2" got
  shift 2
  got="$(curl -sS -m 5 -o "$answer" -w '%{http_code}' "$@")"
  [ "$got" = "$want" ] || fail "$why ($got): $(head -c 300 "$answer")"
}
has() { grep -q "$1" "$answer" || fail "$2"; }

# Through Docker's network this computer is "another computer".
up
get 403 "another computer was let in without PS3UPLOAD_ALLOW_IP" "$base/api/version"
has PS3UPLOAD_ALLOW_IP "the refusal does not say what to set"
echo "ok: other computers are refused until PS3UPLOAD_ALLOW_IP lets them in"

up -e PS3UPLOAD_ALLOW_IP=0.0.0.0/0
get 200 "somebody let in was refused" "$base/api/version"
if [ "${SMOKE_EXPECT_PS3:-0}" = 1 ]; then
  has '"loader":"' "the programs for the PS3 are not inside"
  echo "ok: the programs for the PS3 are inside"
fi
get 200 "the page did not come" "$base/"
has 'id="root"' "this is not the page"
script="$(grep -oE 'src="/assets/[^"]+"' "$answer" | head -1 | cut -d'"' -f2)"
get 200 "the page's script did not come" "$base${script:-/no-script}"
get 403 "another website was let in" -X POST -H 'Origin: https://evil.example' "$base/api/discover"
get 403 "another name was let in" -H 'Host: evil.example' "$base/api/version"
echo "ok: the page comes, other websites are refused"
get 200 "a file cannot be handed over" -X POST --data-binary hello "$base/api/inbox?name=a.txt"
get 200 "the folders cannot be seen" "$base/api/local?path=/"
echo "ok: files can be handed over, folders can be seen"
health=""
for _ in $(seq 1 40); do
  health="$(docker inspect -f '{{.State.Health.Status}}' "$name")"
  [ "$health" = healthy ] && break
  sleep 1
done
[ "$health" = healthy ] || fail "its health is '$health'"
echo "ok: healthy"

up --user 1000:1000 -e PS3UPLOAD_ALLOW_IP=0.0.0.0/0
get 200 "another user cannot keep files" -X POST --data-binary hello "$base/api/inbox?name=a.txt"
echo "ok: works as another user"
ok=1
echo "passed: $image"
