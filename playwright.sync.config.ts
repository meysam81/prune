import { defineConfig, devices } from "@playwright/test";
import * as ports from "./e2e-sync/ports";

// End to end against the real API: `scripts/e2e-sync.sh` (or `just e2e-sync`) builds the sync site
// (PUBLIC_API_URL=the API's address) and runs this config. Site and API are different origins
// on purpose: CORS is exercised. Both servers start with a clean environment and stop on SIGTERM.
const { API, SITE, SITE_PORT } = ports;
const site = SITE;
export default defineConfig({
  testDir: "e2e-sync",
  workers: 1,
  // Headroom that does not depend on how busy the machine is: a flow here waits on a 2 s debounce,
  // a proof of work and real round trips. A hang still fails; it just fails later.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [
    [process.env.CI ? "github" : "list"],
    // scripts/e2e-sync.sh reads this file to name the tests that needed their retry.
    ...(process.env.E2E_SYNC_REPORT
      ? ([["json", { outputFile: process.env.E2E_SYNC_REPORT }]] as const)
      : []),
  ],
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], baseURL: site },
      testIgnore: "webkit.spec.ts",
    },
    {
      name: "webkit",
      // One retry, WebKit only: a request handed to Playwright's route hook occasionally never
      // completes in WebKit under heavy CPU load (about 2%, only under pressure); a real regression
      // fails twice. Chromium has no retries on purpose. scripts/e2e-sync.sh reports retried tests.
      retries: 1,
      use: { ...devices["Desktop Safari"], baseURL: site },
      testMatch: "webkit.spec.ts",
    },
  ],
  webServer: [
    {
      command: `env -i PATH="$PATH" HOME="$HOME" ASTRO_PREVIEW_BACKGROUND=0 bunx astro preview --port ${SITE_PORT} --host localhost`,
      url: `${site}/`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command: "scripts/e2e-sync.sh api",
      url: `${API}/readyz`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 10000 },
    },
  ],
});
