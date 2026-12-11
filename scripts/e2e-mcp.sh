#!/usr/bin/env bash
# End-to-end test of prune-mcp: the built file, over stdio, against the real Go API.
#   scripts/e2e-mcp.sh
# E2E_MCP_API_PORT (default 18090) is the loopback port of the API; E2E_MCP_NODE (default
# node) is the runtime the server under test starts with. Everything started here gets a
# clean environment and a temp directory.
set -euo pipefail
cd "$(dirname "$0")/.."

port="${E2E_MCP_API_PORT:-18090}"
if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
  echo "e2e-mcp: port $port is already in use; set E2E_MCP_API_PORT to a free one" >&2
  exit 2
fi
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

env -u FILESYSTEM_BASE_PATH go build -o "$d/prune" ./cmd/prune
bash scripts/build-mcp.sh >/dev/null
NODE="${E2E_MCP_NODE:-node}" scripts/check-mcp-bundle.sh

# __PRUNE_API__: the driver imports src/lib/api.ts, which reads it at import.
E2E_MCP_API_BIN="$d/prune" E2E_MCP_DIR="$d" E2E_MCP_API_PORT="$port" \
  E2E_MCP_NODE="${E2E_MCP_NODE:-node}" \
  bun run --define '__PRUNE_API__:{"mode":"off"}' scripts/e2e-mcp.ts
