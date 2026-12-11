import type { APIRoute } from "astro";
import { OPERATOR } from "../operator";
import { robotsTxt } from "../robots";

// An endpoint, not a file in public/: the sitemap's address follows the build's origin, and a
// build that names no operator asks not to be indexed.
export const GET: APIRoute = ({ site }) => {
  if (!site) throw new Error("robots.txt needs the site's origin (SITE_URL)");
  return new Response(robotsTxt(site, OPERATOR !== null), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
