process.env.TZ = "Europe/Tallinn";

import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __PRUNE_API__: JSON.stringify({ mode: "off" }),
    __PRUNE_SYNC__: "false",
    __PRUNE_MCP__: "null",
  },
  test: {
    css: true,
    include: [
      "src/**/*.test.ts",
      "shared/**/*.test.ts",
      "scripts/**/*.test.ts",
      "mcp/**/*.test.ts",
    ],
  },
});
