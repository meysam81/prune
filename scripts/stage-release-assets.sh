#!/usr/bin/env bash
# Usage: stage-release-assets.sh <dist-dir> <out-dir>
# Lays out a goreleaser dist as a downloaded release, for
# check-release-binary.sh: GoReleaser uploads the raw binaries under their
# asset names (prune_<ver>_linux_<arch>) but keeps them in per-target
# directories, so copy each one to <out-dir> under its asset name, with
# checksums.txt beside it.
#
# Fails closed, before writing anything, unless the dist is the release
# .goreleaser.yaml describes: exactly one linux amd64 and one linux arm64
# binary, and a checksums.txt that lists each of them once and nothing else
# but their SBOMs. <out-dir> must be new or empty and outside <dist-dir>,
# which is never written. Run it from the directory goreleaser ran in:
# artifacts.json paths are relative to it. Needs jq.
set -euo pipefail

fail() { echo "stage-release-assets: $*" >&2; exit 1; }

[ $# -eq 2 ] || fail "usage: $0 <dist-dir> <out-dir>"
dist=$1
out=$2
artifacts="$dist/artifacts.json"
sums="$dist/checksums.txt"
[ -f "$artifacts" ] || fail "$artifacts not found"
[ -f "$sums" ] || fail "$sums not found"

case "$(realpath -m "$out")/" in
  "$(realpath -m "$dist")"/*) fail "$out is inside $dist" ;;
esac
if [ -e "$out" ]; then
  [ -d "$out" ] || fail "$out is not a directory"
  [ -z "$(ls -A "$out")" ] || fail "$out is not empty"
fi

# goreleaser lists each binary twice: the linux build output `prune` and the
# release asset prune_<ver>_linux_<arch> that points at it. Nothing else.
unexpected=$(jq -r '.[] | select(.type == "Binary")
  | select((.name == "prune" and .goos == "linux" and (.goarch == "amd64" or .goarch == "arm64"))
      or (.name | test("^prune_[^_/]+_linux_(amd64|arm64)$")) | not)
  | "\(.name) (\(.goos)/\(.goarch))"' "$artifacts")
[ -z "$unexpected" ] || fail "unexpected binary in $artifacts: $(head -n 1 <<<"$unexpected")"

assets=$(jq -r '.[] | select(.type == "Binary" and (.name | startswith("prune_"))) | "\(.path) \(.name)"' "$artifacts")
for arch in amd64 arm64; do
  n=$(grep -c "_linux_${arch}\$" <<<"$assets" || true)
  [ "$n" -eq 1 ] || fail "expected one linux_$arch binary in $artifacts, found $n"
done
while read -r path name; do
  [ -f "$path" ] || fail "$path (for $name) not found"
done <<<"$assets"
names=$(awk '{ print $2 }' <<<"$assets")

# checksums.txt (.goreleaser.yaml `checksum`) covers the uploaded binaries and
# their SBOMs: one well-formed line per binary, and no other line.
malformed=$(grep -v -E '^[0-9a-f]{64}  [^ /]+$' "$sums" || true)
[ -z "$malformed" ] || fail "malformed line in $sums: $(head -n 1 <<<"$malformed")"
listed=$(awk '{ print $2 }' "$sums")
dup=$(sort <<<"$listed" | uniq -d)
[ -z "$dup" ] || fail "$sums lists $(head -n 1 <<<"$dup") more than once"
while read -r name; do
  grep -qxF "$name" <<<"$listed" || fail "$sums has no line for $name"
done <<<"$names"
extra=$(grep -vxF -f <(sed 'p; s/$/.sbom.spdx.json/' <<<"$names") <<<"$listed" || true)
[ -z "$extra" ] || fail "$sums lists $(head -n 1 <<<"$extra"), which is neither a release binary nor its SBOM"

mkdir -p "$out"
while read -r path name; do
  cp "$path" "$out/$name"
done <<<"$assets"
cp "$sums" "$out/"
