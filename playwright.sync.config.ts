import { defineConfig, devices } from "@playwright/test";

// End to end against the real API: `scripts/e2e-sync.sh` (or `just e2e-sync`) builds the sync site
// (PUBLIC_API_URL=http://127.0.0.1:18080) and runs this config. Site and API are different origins
// on purpose: CORS is exercised. Both servers start with a clean environment and stop on SIGTERM.
const site = "http://localhost:14322";
export default defineConfig({
  testDir: "e2e-sync",
  workers: 1,
  outputDir: "e2e-sync/.results",
  reporter: process.env.CI ? "github" : "list",
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], baseURL: site },
      testIgnore: "webkit.spec.ts",
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], baseURL: site },
      testMatch: "webkit.spec.ts",
    },
  ],
  webServer: [
    {
      command: `env -i PATH="$PATH" HOME="$HOME" ASTRO_PREVIEW_BACKGROUND=0 bunx astro preview --port 14322 --host localhost`,
      url: `${site}/`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command: "scripts/e2e-sync.sh api",
      url: "http://127.0.0.1:18080/readyz",
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 10000 },
    },
  ],
});
