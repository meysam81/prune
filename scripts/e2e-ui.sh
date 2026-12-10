#!/usr/bin/env bash
# Builds the sync build (an API origin that e2e-ui/mock.ts answers) with visit statistics on (a
# host that e2e-ui/analytics.spec.ts answers; unanswered elsewhere), runs the browser tests, then builds the default site again so `bun run test:e2e` finds the right dist.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'env -u PUBLIC_API_URL -u PUBLIC_POSTHOG_KEY -u PUBLIC_POSTHOG_HOST SITE_URL=http://localhost:4321 bun run build >/dev/null' EXIT
PUBLIC_API_URL=http://127.0.0.1:18081 PUBLIC_POSTHOG_KEY=phc_test \
  PUBLIC_POSTHOG_HOST=http://127.0.0.1:18082 SITE_URL=http://localhost:4321 bun run build >/dev/null
bunx playwright test -c playwright.sync-ui.config.ts "$@"
