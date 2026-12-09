#!/usr/bin/env bash
# Builds the sync build (an API origin that e2e-ui/mock.ts answers), runs the dialog's browser
# tests, then builds the default site again so `bun run test:e2e` finds the right dist.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'env -u PUBLIC_API_URL SITE_URL=http://localhost:4321 bun run build >/dev/null' EXIT
PUBLIC_API_URL=http://127.0.0.1:18081 SITE_URL=http://localhost:4321 bun run build >/dev/null
bunx playwright test -c playwright.sync-ui.config.ts "$@"
