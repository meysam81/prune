process.env.TZ = "Europe/Tallinn";

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "shared/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
