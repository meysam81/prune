#!/usr/bin/env bash
# Packs the Claude Desktop bundle from the built file: <outdir>/prune-mcp_<version>.mcpb and
# its SHA-256 beside it. A bundle is a zip archive with manifest.json at its root; this one is
# made with fixed dates, modes and order, so the same build gives the same bytes.
#   scripts/pack-mcpb.sh <outdir>
# Run scripts/build-mcp.sh first. Needs zip (GitHub's runners have it).
set -euo pipefail
# touch and zip both read the time zone: one fixed zone keeps the dates fixed everywhere.
export TZ=UTC
cd "$(dirname "$0")/.."
outdir="${1:?usage: scripts/pack-mcpb.sh <outdir>}"
command -v zip >/dev/null || { echo "pack-mcpb: zip is not installed" >&2; exit 1; }
version=$(bun -e 'console.log(require("./mcp/package.json").version)')
manifest_version=$(bun -e 'console.log(require("./mcp/manifest.json").version)')
[ "$version" = "$manifest_version" ] || { echo "pack-mcpb: mcp/manifest.json is $manifest_version, mcp/package.json is $version" >&2; exit 1; }
for f in mcp/dist/prune-mcp.js mcp/dist/THIRD_PARTY_LICENSES.txt; do
  [ -f "$f" ] || { echo "pack-mcpb: $f is missing: run scripts/build-mcp.sh" >&2; exit 1; }
done
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/server" "$outdir"
cp mcp/manifest.json LICENSE mcp/dist/THIRD_PARTY_LICENSES.txt "$stage/"
cp mcp/dist/prune-mcp.js "$stage/server/"
chmod 755 "$stage" "$stage/server"
chmod 644 "$stage/manifest.json" "$stage/LICENSE" "$stage/THIRD_PARTY_LICENSES.txt" "$stage/server/prune-mcp.js"
find "$stage" -exec touch -t 198001010000 {} +
file="$(cd "$outdir" && pwd)/prune-mcp_$version.mcpb"
rm -f "$file"
# -X: no extra fields (owner, extended times). The names come sorted, one per line.
(cd "$stage" && printf '%s\n' LICENSE THIRD_PARTY_LICENSES.txt manifest.json server/prune-mcp.js \
  | zip -X -9 -q "$file" -@)
(cd "$outdir" && sha256sum "prune-mcp_$version.mcpb" >"prune-mcp_$version.mcpb.sha256")
echo "pack-mcpb: $file ($(wc -c <"$file") bytes)"
