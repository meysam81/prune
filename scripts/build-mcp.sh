#!/usr/bin/env bash
# Builds prune-mcp into one file, mcp/dist/prune-mcp.js (spec section 4). Not minified: one
# readable file is what a user who audits it gets.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(bun -e 'console.log(require("./mcp/package.json").version)')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "build-mcp: mcp/package.json has no plain version" >&2; exit 1; }
# __PRUNE_API__: src/lib/api.ts reads it at import for the browser's own request();
# prune-mcp calls createRequest(base) itself.
bun build mcp/src/main.ts --target=node --format=esm --outfile=mcp/dist/prune-mcp.js \
  --define '__PRUNE_API__={"mode":"off"}' \
  --define "__PRUNE_MCP_VERSION__=\"$version\"" \
  --banner '#!/usr/bin/env node'
chmod +x mcp/dist/prune-mcp.js
bash scripts/mcp-notices.sh
