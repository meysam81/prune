#!/usr/bin/env bash
# Usage: check-release-binary.sh <dir>
# <dir> holds checksums.txt and prune_<ver>_linux_<arch> for the host's arch.
# Checks the checksum, the --version output, and that a booted binary's
# /readyz reports the same version and its own sha256. Needs curl and jq.
set -euo pipefail

fail() { echo "check-release-binary: $*" >&2; exit 1; }

[ $# -eq 1 ] || fail "usage: $0 <dir>"
dir=$1
[ -f "$dir/checksums.txt" ] || fail "$dir/checksums.txt not found"

case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "unsupported host arch $(uname -m)" ;;
esac

shopt -s nullglob
assets=("$dir"/prune_*_linux_"$arch")
[ ${#assets[@]} -eq 1 ] || fail "expected exactly one prune_<ver>_linux_$arch in $dir, found ${#assets[@]}"
asset=${assets[0]}
name=$(basename "$asset")
ver=${name#prune_}
ver=${ver%_linux_"$arch"}
[ -n "$ver" ] || fail "no version in asset name $name"
[ -x "$asset" ] || fail "$name is not executable"

(cd "$dir" && sha256sum --ignore-missing -c checksums.txt >/dev/null 2>&1) \
  || fail "checksums.txt does not match $name"
want=$(awk -v n="$name" '$2 == n { print $1 }' "$dir/checksums.txt")
[ -n "$want" ] || fail "checksums.txt has no line for $name"

out=$("$asset" --version) || fail "$name --version failed"
got=${out##* }
[ "$got" = "$ver" ] || fail "--version reports '$got', file name says '$ver'"

pid=
tmp=$(mktemp -d)
cleanup() {
  [ -z "$pid" ] || kill "$pid" 2>/dev/null || true
  [ -z "$pid" ] || wait "$pid" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# Reserve a free loopback port, release it and hand it to the server.
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])' 2>/dev/null) \
  || port=$((20000 + RANDOM % 20000))
env -i PATH="$PATH" PRUNE_LISTEN="127.0.0.1:$port" PRUNE_DB_PATH="$tmp/prune.db" "$asset" server >"$tmp/server.log" 2>&1 &
pid=$!

body=
for _ in $(seq 1 50); do
  kill -0 "$pid" 2>/dev/null || fail "server exited early: $(tail -n 3 "$tmp/server.log" | tr '\n' ' ')"
  if body=$(curl -fsS --max-time 2 "http://127.0.0.1:$port/readyz" 2>/dev/null); then break; fi
  body=
  sleep 0.2
done
[ -n "$body" ] || fail "/readyz did not answer on 127.0.0.1:$port"

rver=$(jq -r .version <<<"$body")
rdig=$(jq -r .digest <<<"$body")
[ "$rver" = "$ver" ] || fail "/readyz version '$rver' != '$ver'"
[ "$rdig" = "$want" ] || fail "/readyz digest '$rdig' != checksums.txt '$want'"

# The release binary is API-only: no site, `/` is the JSON 404.
root=$(curl -sS --max-time 2 -o "$tmp/root.body" -w '%{http_code}' "http://127.0.0.1:$port/") \
  || fail "GET / did not answer"
[ "$root" = 404 ] && grep -q '"code":"not_found"' "$tmp/root.body" \
  || fail "GET / answered $root, want the JSON 404 (the release binary has no site)"

echo "check-release-binary: ok $name version=$ver digest=$want"
