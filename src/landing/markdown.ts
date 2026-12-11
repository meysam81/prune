import type { Card, LandingCopy } from "./copy";

/** Where the page's links go; the origin comes from the build. */
export interface Links {
  source: string;
  docker: string;
}

const bullets = (cards: Card[]): string =>
  cards.map((c) => `- **${c.title}.** ${c.body}`).join("\n");

/**
 * The landing page as markdown, for a reader that is a program: the same words in the same
 * order, links absolute, no markup. Served at /index.md, which the page names as its alternate.
 */
export function landingMarkdown(copy: LandingCopy, site: URL, links: Links): string {
  const to = (path: string): string => new URL(path, site).href;
  return [
    `# ${copy.hero.chip}: ${copy.hero.headline}`,
    copy.hero.sub,
    `[${copy.hero.call}](${to("/app/")}) · ${copy.hero.notes.join(" · ")} · [Terms](${to("/terms/")})`,
    `## ${copy.get.heading}`,
    bullets(copy.get.cards),
    `## ${copy.steps.heading}`,
    bullets(copy.steps.cards),
    `## ${copy.more.heading}`,
    bullets(copy.more.cards),
    `## ${copy.privacy.heading}`,
    bullets(copy.privacy.facts),
    `## ${copy.open.heading}`,
    copy.open.body,
    `    ${links.docker}`,
    `[${copy.open.call}](${links.source})`,
    `## ${copy.faq.heading}`,
    ...copy.faq.items.flatMap(({ q, a }) => [`### ${q}`, a]),
    "---",
    `[Privacy](${to("/privacy/")}) · [Terms](${to("/terms/")}) · [Source](${links.source})`,
  ]
    .join("\n\n")
    .concat("\n");
}

/** llms.txt (llmstxt.org): what prune is, in one quote, and where a program can read more. */
/** `mcp`: the MCP version the build's agents page pins, or null in a build without that page. */
export function llmsTxt(
  copy: LandingCopy,
  site: URL,
  source: string,
  mcp: string | null = null,
): string {
  const to = (path: string): string => new URL(path, site).href;
  return [
    "# prune",
    `> ${copy.description}`,
    copy.hero.sub,
    "## Pages",
    [
      `- [What prune is](${to("/index.md")}): the landing page as markdown`,
      `- [Privacy](${to("/privacy/")}): what prune stores, what its server and its host can see, and how long`,
      `- [Terms](${to("/terms/")}): the terms for using prune`,
      `- [The board](${to("/app/")}): the app itself; it runs in a browser`,
      ...(mcp === null
        ? []
        : [
            `- [Agents](${to("/agents/")}): connect an AI assistant with a local MCP server, version ${mcp}`,
          ]),
    ].join("\n"),
    "## Source",
    `- [Code](${source}): AGPL-3.0, with the instructions to run your own copy`,
  ]
    .join("\n\n")
    .concat("\n");
}
