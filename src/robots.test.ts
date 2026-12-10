import { expect, test } from "vitest";
import { robotsTxt } from "./robots";

const SITE = new URL("https://prune.example/");
const SIGNAL = /^Content-Signal: search=yes, ai-input=yes, ai-train=yes$/gm;

test("an indexable build welcomes search, answer and training crawlers by name", () => {
  const txt = robotsTxt(SITE, true);
  for (const bot of [
    "*",
    "OAI-SearchBot",
    "Claude-SearchBot",
    "PerplexityBot",
    "GPTBot",
    "ClaudeBot",
    "Google-Extended",
    "Applebot-Extended",
    "CCBot",
    "Bytespider",
    "Amazonbot",
  ])
    expect(txt, bot).toContain(`User-agent: ${bot}\n`);
  expect(txt).not.toContain("Disallow");
  // One signal per group: a crawler that matches a named group never reads the `*` group.
  expect(txt.match(SIGNAL)).toHaveLength(3);
  expect(txt.match(/^Allow: \/$/gm)).toHaveLength(3);
});

test("an indexable build ends by naming the sitemap on its own origin", () => {
  expect(robotsTxt(SITE, true).trimEnd().split("\n").at(-1)).toBe(
    "Sitemap: https://prune.example/sitemap.xml",
  );
});

test("a build that is not indexable lets its pages say so, and closes its text copies", () => {
  // A crawler kept out by robots.txt never reads a page's noindex, and the address can then
  // still be listed: the pages stay readable. The markdown and llms.txt copies can carry no
  // such tag, so those two are closed here.
  expect(robotsTxt(SITE, false)).toBe("User-agent: *\nDisallow: /index.md\nDisallow: /llms.txt\n");
});
