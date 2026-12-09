#!/usr/bin/env bash
# End-to-end sync tests: the real browser client against the real Go API.
#   scripts/e2e-sync.sh        build the sync site, run Playwright (it starts both servers)
#   scripts/e2e-sync.sh api    build and run the API only (what Playwright's webServer calls)
# Everything started here gets a clean environment, a temp directory and a loopback port.
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-run}" in
api)
  d=$(mktemp -d)
  pid=
  cleanup() {
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
    rm -rf "$d"
  }
  trap cleanup EXIT
  trap 'exit 143' INT TERM
  env -u FILESYSTEM_BASE_PATH go build -o "$d/prune" ./cmd/prune
  # The suite sends its own X-Forwarded-For per test (the create limit is 5 an hour per address),
  # so the loopback peer is a trusted proxy.
  env -i PATH="$PATH" HOME="$d" PRUNE_LISTEN=127.0.0.1:18080 PRUNE_DB_PATH="$d/prune.db" \
    PRUNE_WEB_ORIGIN=http://localhost:14322 PRUNE_TRUSTED_PROXIES=127.0.0.1/32 \
    PRUNE_LOG_LEVEL=warn "$d/prune" server &
  pid=$!
  wait "$pid"
  ;;
run)
  # The sync build replaces dist/; put the default build back so `bun run test:e2e` finds its own.
  if [ -z "${CI:-}" ]; then
    trap 'env -u PUBLIC_API_URL SITE_URL=http://localhost:4321 bun run build >/dev/null' EXIT
  fi
  SITE_URL=http://localhost:4321 PUBLIC_API_URL=http://127.0.0.1:18080 bun run build >/dev/null
  bunx playwright test -c playwright.sync.config.ts "${@:2}"
  ;;
*)
  echo "usage: scripts/e2e-sync.sh [api|run]" >&2
  exit 2
  ;;
esac
