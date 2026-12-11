#!/usr/bin/env bash
# Prints <version> when the npm registry has that version of @prune-day/mcp, and nothing when it
# does not. The site names a version in its setup commands only when it can be installed.
#   scripts/mcp-published.sh <version>
# Env: MCP_REGISTRY_URL (https://registry.npmjs.org), TRIES (6), INTERVAL_SECONDS (5).
# Each try waits 5 s at most, so the whole question takes 55 s at most.
# Anything but a 200 is asked again (a version published a moment ago can still be a 404 at the
# edge). After the last try the answer is "not published": exit 0 and nothing printed, with a
# warning on stderr unless the registry plainly said 404. A deploy never fails on npm, and waits
# on it for a minute at most. A malformed version exits 2.
set -euo pipefail
version="${1:?usage: scripts/mcp-published.sh <version>}"
registry="${MCP_REGISTRY_URL:-https://registry.npmjs.org}"
tries="${TRIES:-6}"
interval="${INTERVAL_SECONDS:-5}"
LC_ALL=C
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "mcp-published: the version must be X.Y.Z, got '$version'" >&2; exit 2; }
url="$registry/@prune-day%2Fmcp/$version"
status=000
for ((i = 1; i <= tries; i++)); do
  status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$url" 2>/dev/null) || status=000
  if [ "$status" = 200 ]; then
    echo "$version"
    exit 0
  fi
  if [ "$i" -lt "$tries" ]; then sleep "$interval"; fi
done
if [ "$status" != 404 ]; then
  echo "mcp-published: the registry answered $status for $version after $tries tries; treating it as not published" >&2
fi
