import { defineConfig, devices } from "@playwright/test";

// Browser tests of the sync dialog against `e2e-ui/mock.ts`. They need the SYNC build
// (`PUBLIC_API_URL=http://127.0.0.1:18081`): run them with `bun run test:e2e:ui`.
export default defineConfig({
  testDir: "e2e-ui",
  workers: 1,
  outputDir: "e2e/.results",
  use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:14323" },
  webServer: {
    command: "bunx astro preview --port 14323 --host localhost",
    url: "http://localhost:14323/",
    env: { ASTRO_PREVIEW_BACKGROUND: "0" },
    reuseExistingServer: false,
  },
});
