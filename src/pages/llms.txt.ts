import type { APIRoute } from "astro";
import { SITE } from "../../shared/site";

/** llms.txt: a title, a one-line summary and the pages this build has (llmstxt.org). */
export const GET: APIRoute = ({ site }) => {
  const url = (path: string): string => new URL(path, site).href;
  const lines = [
    `# ${SITE.name}`,
    "",
    `> ${SITE.tagline}`,
    "",
    "## Pages",
    "",
    `- [Board](${url("/app/")}): the kanban board; it runs in the browser`,
    ...(__PRUNE_MCP__ === null
      ? []
      : [
          `- [Agents](${url("/agents/")}): connect an AI assistant with a local MCP server, version ${__PRUNE_MCP__}`,
        ]),
    `- [Privacy](${url("/privacy/")}): what is stored and who can see it`,
    `- [Terms](${url("/terms/")})`,
    "",
    "## Source",
    "",
    `- [Source code](${SITE.source})`,
    "",
  ];
  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
