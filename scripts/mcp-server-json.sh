#!/usr/bin/env bash
# Prints the MCP Registry entry for a release: mcp/server.json with the version, the bundle's
# release URL and its SHA-256 filled in. Those are known only once the release exists.
#   scripts/mcp-server-json.sh <version> <sha256 of the .mcpb>
set -euo pipefail
cd "$(dirname "$0")/.."
version="${1:?usage: scripts/mcp-server-json.sh <version> <sha256>}"
sha="${2:?usage: scripts/mcp-server-json.sh <version> <sha256>}"
LC_ALL=C
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "mcp-server-json: the version must be X.Y.Z, got '$version'" >&2; exit 2; }
[[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo "mcp-server-json: the checksum must be 64 lowercase hex characters" >&2; exit 2; }
jq --arg v "$version" --arg sha "$sha" '
  .version = $v
  | (.packages[] | select(.registryType == "npm") | .version) = $v
  | (.packages[] | select(.registryType == "mcpb"))
      |= (.identifier = "https://github.com/meysam81/prune/releases/download/v\($v)/prune-mcp_\($v).mcpb"
          | .fileSha256 = $sha)
' mcp/server.json
