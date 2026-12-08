import vue from "@astrojs/vue";
import { defineConfig, fontProviders } from "astro/config";
import type { AstroIntegration } from "astro";
import { connectSrc, readPublicEnv, readSiteUrl } from "./src/build-env";

const { apiUrl } = readPublicEnv(process.env, "dev");

function buildEnv(): AstroIntegration {
  return {
    name: "build-env",
    hooks: {
      "astro:config:setup": ({ command, updateConfig }) => {
        const { siteUrl, errors } = readSiteUrl(process.env.SITE_URL, command);
        const publicEnv = readPublicEnv(process.env, command);
        const all = [...errors, ...publicEnv.errors];
        if (all.length > 0) throw new Error(all.join("\n"));
        updateConfig({ site: siteUrl });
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
        connectSrc(apiUrl),
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
    },
  },
});
