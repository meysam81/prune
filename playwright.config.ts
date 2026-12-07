import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  outputDir: "e2e/.results",
  use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:14321" },
  webServer: {
    command: "bunx astro preview --port 14321 --host localhost",
    url: "http://localhost:14321/",
    env: { ASTRO_PREVIEW_BACKGROUND: "0" },
    reuseExistingServer: !process.env.CI,
  },
});
