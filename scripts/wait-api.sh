#!/usr/bin/env bash
# Poll the API until /api/v1/version reports the release being deployed.
# Env: API_URL (origin), WANT_TAG (vX.Y.Z or X.Y.Z), TIMEOUT_SECONDS (1800),
# INTERVAL_SECONDS (15). A newer version keeps polling: a later release
# deploys its own site.
set -euo pipefail

: "${API_URL:?API_URL is required}"
: "${WANT_TAG:?WANT_TAG is required}"
timeout="${TIMEOUT_SECONDS:-1800}"
interval="${INTERVAL_SECONDS:-15}"
want="${WANT_TAG#v}"
url="${API_URL%/}/api/v1/version"

deadline=$(($(date +%s) + timeout))
last="none (no valid response)"
while true; do
  if body=$(curl -fsS --max-time 10 "$url" 2>/dev/null); then
    if got=$(jq -er '.version | strings' <<<"$body" 2>/dev/null); then
      last="$got"
      if [ "$got" = "$want" ]; then
        echo "API reports $got"
        exit 0
      fi
    fi
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "timed out after ${timeout}s waiting for $want; last version seen: $last" >&2
    exit 1
  fi
  sleep "$interval"
done
