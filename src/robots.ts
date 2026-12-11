/**
 * robots.txt for this build. An indexable build welcomes every crawler and says so to the AI
 * crawlers by name, with one Content-Signal line per group: a crawler that matches a named
 * group never reads the `*` group.
 *
 * A build that is not indexable (it names no operator) says so in each page (`noindex`), and a
 * crawler must be able to read the page to see that: one kept out by robots.txt can still list
 * the address. So the pages stay open, and only the text copies, which can carry no such tag,
 * are closed.
 */
const SIGNAL = "Content-Signal: search=yes, ai-input=yes, ai-train=yes";

/** They fetch the pages an assistant answers from. */
const AI_SEARCH = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"];
/** They collect training data. */
const AI_TRAINING = [
  "GPTBot",
  "ClaudeBot",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
  "Bytespider",
  "Amazonbot",
];

const group = (agents: string[]): string =>
  [...agents.map((a) => `User-agent: ${a}`), SIGNAL, "Allow: /"].join("\n");

export function robotsTxt(site: URL, indexable: boolean): string {
  if (!indexable) return "User-agent: *\nDisallow: /index.md\nDisallow: /llms.txt\n";
  return [
    group(["*"]),
    group(AI_SEARCH),
    group(AI_TRAINING),
    `Sitemap: ${new URL("/sitemap.xml", site).href}`,
  ]
    .join("\n\n")
    .concat("\n");
}
