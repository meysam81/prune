#!/usr/bin/env bash
# Checks the built prune-mcp file (spec 11.3). NODE names the runtime to start it with.
set -euo pipefail
cd "$(dirname "$0")/.."
f=mcp/dist/prune-mcp.js
fail() { echo "check-mcp-bundle: $1" >&2; exit 1; }
[ -f "$f" ] || fail "$f is missing: run scripts/build-mcp.sh"
[ "$(head -n 1 "$f")" = '#!/usr/bin/env node' ] || fail "$f does not start with the shebang"
# Nothing of the web app's interface or its visit statistics belongs in this file.
if grep -q -e 'pinia' -e '@vue' -e 'createApp' "$f" || grep -q -i 'posthog' "$f"; then
  fail "$f contains interface or analytics code"
fi
# Every package bundled into the file (bun names each module's path in a comment) has its
# licence in the notices file beside it.
n=mcp/dist/THIRD_PARTY_LICENSES.txt
[ -f "$n" ] || fail "$n is missing: run scripts/build-mcp.sh"
bundled=$(grep -o '^// [^ ]*node_modules/[^ ]*' "$f" | sed -E 's#^// .*node_modules/((@[^/]+/)?[^/]+)/.*#\1#' | sort -u || true)
[ -n "$bundled" ] || fail "no bundled package was found in $f: has the bundler stopped naming modules?"
for p in $bundled; do
  grep -q -E "^${p}@[0-9]" "$n" || fail "$p is bundled but $n does not carry its licence: add it to scripts/mcp-notices.sh"
done
# A bundled file may carry other packages inside it: the MCP SDK ships its own dependencies
# pre-bundled and marks each with a //#region .../node_modules/.pnpm/<name>@<version>/... line
# (a scoped name is written @scope+name there). bun names only the SDK's file, so read it.
carried=$(grep -o '^// [^ ]*node_modules/[^ ]*' "$f" | sort -u | while read -r _ m; do
  m="node_modules/${m#*node_modules/}"
  [ -f "$m" ] || fail "$m is bundled into $f but is not installed: run bun install"
  grep -o '^//#region [^ ]*/node_modules/\.pnpm/[^/]*' "$m" || true
done | sed -E 's#.*/\.pnpm/##; s#^(@?[^@]+)@.*#\1#; s#^(@[^+]+)\+#\1/#' | sort -u)
for p in $carried; do
  where="add it to the second list in scripts/mcp-notices.sh, with its licence in mcp/licenses/$p.txt"
  [ -f "mcp/licenses/$p.txt" ] || fail "$p is carried inside a bundled file but mcp/licenses/$p.txt is missing: $where"
  grep -q -E "^${p}@[0-9]" "$n" || fail "$p is carried inside a bundled file but $n does not carry its licence: $where"
done
version=$(bun -e 'console.log(require("./mcp/package.json").version)')
# No kit, stdin closed: it must start, say so on stderr, write nothing to stdout and exit 0.
out=$(mktemp)
err=$(mktemp)
trap 'rm -f "$out" "$err"' EXIT
env -i PATH="$PATH" "${NODE:-node}" "$f" </dev/null >"$out" 2>"$err" || fail "$f exited non-zero with its stdin closed"
[ ! -s "$out" ] || fail "$f wrote to stdout without being asked anything"
grep -q -x -F "prune-mcp: $version; api not configured; read and write" "$err" \
  || fail "the start line does not name version $version: $(head -n 1 "$err")"
echo "check-mcp-bundle: ok (version $version, $(wc -c <"$f") bytes, $(wc -w <<<"$bundled") bundled packages, $(wc -w <<<"$carried") carried inside them)"
