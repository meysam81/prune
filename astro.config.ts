import vue from "@astrojs/vue";
import { defineConfig, fontProviders } from "astro/config";
import type { AstroIntegration } from "astro";
import {
  connectSrc,
  readAnalyticsEnv,
  readMcpEnv,
  readOperatorEnv,
  readPublicEnv,
  readSiteUrl,
} from "./src/build-env";

// Read once: the CSP and the client bundle (`__PRUNE_API__`) agree by construction.
// `.env` files are ignored for this variable on purpose.
const publicEnv = readPublicEnv(process.env);
const operatorEnv = readOperatorEnv(process.env);
const analyticsEnv = readAnalyticsEnv(process.env);
const mcpEnv = readMcpEnv(process.env, publicEnv.api);

function buildEnv(): AstroIntegration {
  return {
    name: "build-env",
    hooks: {
      "astro:config:setup": ({ command, updateConfig, injectRoute }) => {
        const { siteUrl, errors } = readSiteUrl(process.env.SITE_URL, command);
        const all = [
          ...errors,
          ...publicEnv.errors,
          ...operatorEnv.errors,
          ...analyticsEnv.errors,
          ...mcpEnv.errors,
        ];
        if (all.length > 0) throw new Error(all.join("\n"));
        updateConfig({
          site: siteUrl,
          vite: {
            define: {
              __PRUNE_API__: JSON.stringify(publicEnv.api),
              // With sync off Rollup drops every import this guards.
              __PRUNE_SYNC__: JSON.stringify(publicEnv.api.mode !== "off"),
              // Printed by the privacy and terms pages at build time; null: no operator.
              __PRUNE_OPERATOR__: JSON.stringify(operatorEnv.operator),
              // null: no analytics; the layout then renders no script and the bundle has none.
              __PRUNE_ANALYTICS__: JSON.stringify(analyticsEnv.analytics),
              // The version the agents page pins; null: the build has no agents page.
              __PRUNE_MCP__: JSON.stringify(mcpEnv.version),
            },
          },
        });
        if (mcpEnv.version !== null) {
          injectRoute({ pattern: "/agents", entrypoint: "./src/agents/AgentsPage.astro" });
        }
      },
    },
  };
}

export default defineConfig({
  output: "static",
  trailingSlash: "always",
  integrations: [vue({ appEntrypoint: "/src/board/app" }), buildEnv()],
  fonts: [
    {
      provider: fontProviders.local(),
      name: "Figtree",
      cssVariable: "--font-figtree",
      fallbacks: ["system-ui", "sans-serif"],
      options: {
        variants: [
          {
            weight: "400 700",
            style: "normal",
            src: ["./src/assets/fonts/figtree-latin-wght.woff2"],
          },
        ],
      },
    },
    {
      provider: fontProviders.local(),
      name: "DM Mono",
      cssVariable: "--font-dm-mono",
      fallbacks: ["ui-monospace", "monospace"],
      options: {
        variants: [
          {
            weight: 400,
            style: "normal",
            src: ["./src/assets/fonts/dm-mono-latin-400.woff2"],
          },
          {
            weight: 500,
            style: "normal",
            src: ["./src/assets/fonts/dm-mono-latin-500.woff2"],
          },
        ],
      },
    },
  ],
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        connectSrc(publicEnv.api, analyticsEnv.analytics),
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
    },
  },
});
