#!/usr/bin/env bash
# Does what a release does with the built file, so a broken script fails on a pull request
# instead of on a release: packs the Claude Desktop bundle into <dir>, checks that the archive
# holds the file its own manifest starts, and that the registry entry carries the bundle's
# checksum.
#   scripts/check-mcpb.sh <dir>
# Run scripts/build-mcp.sh first. Needs zip, unzip and jq (GitHub's runners have them).
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${1:?usage: scripts/check-mcpb.sh <dir>}"
fail() { echo "check-mcpb: $1" >&2; exit 1; }
scripts/pack-mcpb.sh "$dir"
version=$(jq -er .version mcp/package.json)
file="$dir/prune-mcp_$version.mcpb"
entries=$(unzip -Z1 "$file")
# Read from the manifest inside the archive: that is the one Claude Desktop reads.
entry=$(unzip -p "$file" manifest.json | jq -er .server.entry_point)
arg=$(unzip -p "$file" manifest.json | jq -er '.server.mcp_config.args[0] | ltrimstr("${__dirname}/")')
for p in "$entry" "$arg"; do
  grep -qxF "$p" <<<"$entries" || fail "$file does not hold $p, which its manifest starts"
done
sha=$(cut -d' ' -f1 "$file.sha256")
scripts/mcp-server-json.sh "$version" "$sha" \
  | jq -e --arg sha "$sha" '.packages[] | select(.registryType == "mcpb") | .fileSha256 == $sha' >/dev/null \
  || fail "the registry entry for $version does not carry the bundle's checksum $sha"
echo "check-mcpb: ok ($file holds $entry; the registry entry carries $sha)"
