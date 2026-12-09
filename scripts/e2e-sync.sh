#!/usr/bin/env bash
# End-to-end sync tests: the real browser client against the real Go API.
#   scripts/e2e-sync.sh        build the sync site, run Playwright (it starts both servers)
#   scripts/e2e-sync.sh api    build and run the API only (what Playwright's webServer calls)
# Everything started here gets a clean environment, a temp directory and a loopback port.
set -euo pipefail
cd "$(dirname "$0")/.."

# The two ports, from the environment so that two runs (or a run and someone's dev server) can live
# side by side. The site build's API address and the API's allowed web origin derive from them.
export E2E_SYNC_API_PORT="${E2E_SYNC_API_PORT:-18080}"
export E2E_SYNC_SITE_PORT="${E2E_SYNC_SITE_PORT:-14322}"
api_port=$E2E_SYNC_API_PORT
site_port=$E2E_SYNC_SITE_PORT

port_free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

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
  env -i PATH="$PATH" HOME="$d" PRUNE_LISTEN=127.0.0.1:$api_port PRUNE_DB_PATH="$d/prune.db" \
    PRUNE_WEB_ORIGIN=http://localhost:$site_port PRUNE_TRUSTED_PROXIES=127.0.0.1/32 \
    PRUNE_LOG_LEVEL=warn "$d/prune" server &
  pid=$!
  wait "$pid"
  ;;
run)
  for port in "$api_port" "$site_port"; do
    port_free "$port" || { echo "e2e-sync: port $port is already in use; set E2E_SYNC_API_PORT and E2E_SYNC_SITE_PORT to free ones" >&2; exit 2; }
  done
  child=
  stop() {
    # Playwright stops its servers and browsers on SIGINT, not on SIGTERM. Wait for it: the build
    # below replaces dist/, and must not do that under a preview that is still running.
    if [ -n "$child" ]; then
      kill -INT -- "-$child" 2>/dev/null || true
      wait "$child" 2>/dev/null || true
    fi
  }
  restore() {
    stop
    # The sync build replaces dist/; put the default build back so `bun run test:e2e` finds its own.
    if [ -z "${CI:-}" ]; then env -u PUBLIC_API_URL SITE_URL=http://localhost:4321 bun run build >/dev/null; fi
  }
  trap restore EXIT
  trap 'exit 143' TERM
  trap 'exit 130' INT
  # Warm the Go build cache here: Playwright gives the API 60 s to start, and a cold build
  # (CI) inside that window is the slowest thing the suite does.
  env -u FILESYSTEM_BASE_PATH go build -o /dev/null ./cmd/prune
  SITE_URL=http://localhost:4321 PUBLIC_API_URL=http://127.0.0.1:$api_port bun run build >/dev/null
  setsid node_modules/.bin/playwright test -c playwright.sync.config.ts "${@:2}" &
  child=$!
  wait "$child"
  rc=$?
  child=
  exit "$rc"
  ;;
*)
  echo "usage: scripts/e2e-sync.sh [api|run]" >&2
  exit 2
  ;;
esac
