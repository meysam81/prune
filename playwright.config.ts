import { defineConfig, devices } from "@playwright/test";

// CI runs Chromium. `E2E_ALL_BROWSERS=1` adds Firefox and WebKit, for the few tests whose
// behaviour is the browser's (a half-typed date field): `-g "year" --project=firefox`.
const all = process.env.E2E_ALL_BROWSERS === "1";

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  outputDir: "e2e/.results",
  use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:14321" },
  projects: all
    ? [
        { name: "chromium", use: devices["Desktop Chrome"] },
        { name: "firefox", use: devices["Desktop Firefox"] },
        { name: "webkit", use: devices["Desktop Safari"] },
      ]
    : undefined,
  webServer: {
    command: "bunx astro preview --port 14321 --host localhost",
    url: "http://localhost:14321/",
    env: { ASTRO_PREVIEW_BACKGROUND: "0" },
    reuseExistingServer: !process.env.CI,
  },
});
