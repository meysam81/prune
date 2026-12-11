#!/usr/bin/env bash
# Writes mcp/dist/THIRD_PARTY_LICENSES.txt: the licence of every package bundled into
# mcp/dist/prune-mcp.js. The list is fixed on purpose: a new bundled package must be added here
# by hand, and scripts/check-mcp-bundle.sh fails until the file names it.
set -euo pipefail
cd "$(dirname "$0")/.."
packages=(@modelcontextprotocol/server @modelcontextprotocol/core @opentelemetry/api zod ky)
out=mcp/dist/THIRD_PARTY_LICENSES.txt
mkdir -p mcp/dist
{
  echo "prune-mcp bundles the packages below. Each is reproduced under its own licence."
  for p in "${packages[@]}"; do
    # A package may sit under another's node_modules; take the copy the bundle resolves first.
    dir=$(bun -e 'console.log(require("node:path").dirname(require.resolve(process.argv[1] + "/package.json", { paths: [process.argv[2], process.cwd()] })))' "$p" "$PWD/node_modules/@modelcontextprotocol/server")
    version=$(bun -e 'console.log(require(process.argv[1] + "/package.json").version)' "$dir")
    license=$(find "$dir" -maxdepth 1 -type f -iname 'license*' | sort | head -n 1)
    [ -n "$license" ] || { echo "mcp-notices: $p has no licence file in $dir" >&2; exit 1; }
    printf '\n================================================================\n%s@%s\n================================================================\n\n' "$p" "$version"
    cat "$license"
    # Apache-2.0 asks for a NOTICE file to travel with the code when a package ships one.
    find "$dir" -maxdepth 1 -type f -iname 'notice*' | sort | while read -r notice; do
      printf '\n--- %s ---\n\n' "$(basename "$notice")"
      cat "$notice"
    done
  done
} >"$out"
echo "mcp-notices: $out ($(wc -l <"$out") lines, ${#packages[@]} packages)"
