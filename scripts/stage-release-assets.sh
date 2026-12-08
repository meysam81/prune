#!/usr/bin/env bash
# Usage: stage-release-assets.sh <dist-dir> <out-dir>
# Lays out a goreleaser dist as a downloaded release, for
# check-release-binary.sh: GoReleaser uploads the raw binaries under their
# asset names (prune_<ver>_linux_<arch>) but keeps them in per-target
# directories, so copy each one to <out-dir> under its asset name, with
# checksums.txt beside it. <dist-dir> is left untouched. Run it from the
# directory goreleaser ran in: artifacts.json paths are relative to it.
# Needs jq.
set -euo pipefail

fail() { echo "stage-release-assets: $*" >&2; exit 1; }

[ $# -eq 2 ] || fail "usage: $0 <dist-dir> <out-dir>"
dist=$1
out=$2
[ -f "$dist/artifacts.json" ] || fail "$dist/artifacts.json not found"
[ -f "$dist/checksums.txt" ] || fail "$dist/checksums.txt not found"

binaries=$(jq -r '.[] | select(.type == "Binary" and (.name | startswith("prune_"))) | "\(.path) \(.name)"' \
  "$dist/artifacts.json")
[ -n "$binaries" ] || fail "$dist/artifacts.json lists no prune_* binary"

mkdir -p "$out"
while read -r path name; do
  [ -f "$path" ] || fail "$path (for $name) not found"
  cp "$path" "$out/$name"
done <<<"$binaries"
cp "$dist/checksums.txt" "$out/"
