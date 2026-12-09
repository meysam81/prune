process.env.TZ = "Europe/Tallinn";

import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { __PRUNE_API__: JSON.stringify({ mode: "off" }), __PRUNE_SYNC__: "false" },
  test: {
    css: true,
    include: ["src/**/*.test.ts", "shared/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
