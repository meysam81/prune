import vue from "@astrojs/vue";
import { defineConfig } from "astro/config";
import type { AstroIntegration } from "astro";
import { readSiteUrl } from "./src/build-env";

function buildEnv(): AstroIntegration {
  return {
    name: "build-env",
    hooks: {
      "astro:config:setup": ({ command, updateConfig }) => {
        const { siteUrl, errors } = readSiteUrl(process.env.SITE_URL, command);
        if (errors.length > 0) throw new Error(errors.join("\n"));
        updateConfig({ site: siteUrl });
      },
    },
  };
}

export default defineConfig({
  output: "static",
  trailingSlash: "always",
  integrations: [vue(), buildEnv()],
});
