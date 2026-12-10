import type { APIRoute } from "astro";
import { SITE } from "../../shared/site";
import { landing } from "../landing/copy";
import { landingMarkdown } from "../landing/markdown";

// The landing page for a reader that is a program (the page names this file as its alternate).
export const GET: APIRoute = ({ site }) => {
  if (!site) throw new Error("index.md needs the site's origin (SITE_URL)");
  const links = { source: SITE.source, docker: SITE.dockerRun };
  return new Response(landingMarkdown(landing(__PRUNE_SYNC__), site, links), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
