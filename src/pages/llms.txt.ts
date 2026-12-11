import type { APIRoute } from "astro";
import { SITE } from "../../shared/site";
import { landing } from "../landing/copy";
import { llmsTxt } from "../landing/markdown";

export const GET: APIRoute = ({ site }) => {
  if (!site) throw new Error("llms.txt needs the site's origin (SITE_URL)");
  return new Response(llmsTxt(landing(__PRUNE_SYNC__), site, SITE.source, __PRUNE_MCP__), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
