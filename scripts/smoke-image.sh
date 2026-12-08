#!/usr/bin/env bash
# Usage: smoke-image.sh <image> <full|api>
# Starts the image on a loopback port with its own volume, waits for its
# HEALTHCHECK, and asserts what the mode promises. Removes the container and
# the volume on exit.
set -euo pipefail

fail() { echo "smoke-image: FAIL: $*" >&2; exit 1; }

[ $# -eq 2 ] || fail "usage: $0 <image> <full|api>"
image=$1
mode=$2
case "$mode" in full | api) ;; *) fail "mode must be full or api" ;; esac

name="prune-smoke-$$-$RANDOM"
vol="$name-data"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$vol" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# The image must not run as root.
user=$(docker image inspect --format '{{.Config.User}}' "$image")
[ "$user" = "65532:65532" ] || fail "the image runs as '$user', want 65532:65532"

docker volume create "$vol" >/dev/null
docker run -d --name "$name" -p 127.0.0.1:0:8080 -v "$vol:/data" "$image" >/dev/null \
  || fail "the image did not start"

port=$(docker port "$name" 8080/tcp | head -n1 | sed 's/.*://')
[ -n "$port" ] || fail "no published port"
base="http://127.0.0.1:$port"

health=
for _ in $(seq 1 60); do
  health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$name")
  [ "$health" = healthy ] && break
  [ "$(docker inspect --format '{{.State.Running}}' "$name")" = true ] \
    || fail "the container exited: $(docker logs "$name" 2>&1 | tail -n 3 | tr '\n' ' ')"
  sleep 1
done
[ "$health" = healthy ] || fail "HEALTHCHECK is '$health', want healthy"

# status <path> <expected> [content-type-prefix] [body-substring]
check() {
  local path=$1 want=$2 ctype=${3:-} sub=${4:-} out code ct body
  out=$(curl -sS --max-time 5 -o /tmp/smoke-body.$$ -w '%{http_code} %{content_type}' "$base$path") \
    || fail "GET $path did not answer"
  code=${out%% *}
  ct=${out#* }
  body=$(cat /tmp/smoke-body.$$)
  rm -f /tmp/smoke-body.$$
  [ "$code" = "$want" ] || fail "GET $path = $code, want $want"
  [ -z "$ctype" ] || [[ "$ct" == "$ctype"* ]] || fail "GET $path content-type '$ct', want $ctype"
  [ -z "$sub" ] || [[ "$body" == *"$sub"* ]] || fail "GET $path body lacks $sub"
}

check /api/v1/version 200 application/json '"version"'
check /readyz 200 application/json '"digest"'
case "$mode" in
  full)
    check / 200 text/html
    check /nope.js 404 application/json '"code":"not_found"'
    ;;
  api)
    check / 404 application/json '"code":"not_found"'
    ;;
esac

echo "smoke-image: ok $image ($mode)"
