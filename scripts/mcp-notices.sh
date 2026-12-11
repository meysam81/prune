#!/usr/bin/env bash
# Writes mcp/dist/THIRD_PARTY_LICENSES.txt: the licence of every package bundled into
# mcp/dist/prune-mcp.js. The lists are fixed on purpose: a new bundled package must be added here
# by hand, and scripts/check-mcp-bundle.sh fails until the file names it.
set -euo pipefail
cd "$(dirname "$0")/.."
packages=(@modelcontextprotocol/server @modelcontextprotocol/core @opentelemetry/api zod ky)
# Carried inside the MCP SDK's own files, which mark each with a
# //#region .../node_modules/.pnpm/<name>@<version>/... line: the version comes from there. Not all
# of them are installed at that version, so each licence is kept in mcp/licenses/<name>.txt,
# verbatim from that version's npm tarball.
carried=(ajv ajv-formats fast-deep-equal fast-uri json-schema-traverse content-type)
f=mcp/dist/prune-mcp.js
out=mcp/dist/THIRD_PARTY_LICENSES.txt
[ -f "$f" ] || { echo "mcp-notices: $f is missing: run scripts/build-mcp.sh" >&2; exit 1; }
markers=$(grep -o '^// [^ ]*node_modules/[^ ]*' "$f" | sort -u | while read -r _ m; do
  grep -o '^//#region [^ ]*/node_modules/\.pnpm/[^/]*' "node_modules/${m#*node_modules/}" || true
done | sed -E 's#.*/\.pnpm/##; s#^(@?[^@]+)@([^_]+).*#\1@\2#; s#^(@[^+]+)\+#\1/#' | sort -u)
versions=()
for p in "${carried[@]}"; do
  v=$(sed -n "s#^$p@##p" <<<"$markers")
  [[ "$v" =~ ^[0-9][^[:space:]]*$ ]] || { echo "mcp-notices: $p is not marked once in the MCP SDK's bundled files" >&2; exit 1; }
  [ -f "mcp/licenses/$p.txt" ] || { echo "mcp-notices: $p has no licence file mcp/licenses/$p.txt" >&2; exit 1; }
  versions+=("$v")
done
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
  printf '\n\n%s\n' "The packages below are carried inside the MCP SDK (@modelcontextprotocol/server): its own files bundle them, so prune-mcp.js holds them too."
  for i in "${!carried[@]}"; do
    printf '\n================================================================\n%s@%s\n================================================================\n\n' "${carried[$i]}" "${versions[$i]}"
    cat "mcp/licenses/${carried[$i]}.txt"
  done
} >"$out"
echo "mcp-notices: $out ($(wc -l <"$out") lines, ${#packages[@]} packages, ${#carried[@]} carried inside the MCP SDK)"
