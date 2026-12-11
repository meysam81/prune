import { expect, test } from "vitest";
import { landing } from "./copy";
import { landingMarkdown, llmsTxt } from "./markdown";

const SITE = new URL("https://prune.example/");
const LINKS = { source: "https://example.test/src", docker: "docker run prune" };

test("the markdown copy carries every heading, card and question of the page", () => {
  for (const sync of [true, false]) {
    const copy = landing(sync);
    const md = landingMarkdown(copy, SITE, LINKS);
    expect(md.startsWith(`# ${copy.hero.chip}: ${copy.hero.headline}\n`)).toBe(true);
    expect(md).toContain(copy.hero.sub);
    for (const heading of [
      copy.get.heading,
      copy.steps.heading,
      copy.more.heading,
      copy.privacy.heading,
      copy.open.heading,
      copy.faq.heading,
    ])
      expect(md, heading).toContain(`\n## ${heading}\n`);
    for (const card of [
      ...copy.get.cards,
      ...copy.steps.cards,
      ...copy.more.cards,
      ...copy.privacy.facts,
    ]) {
      expect(md, card.title).toContain(card.title);
      expect(md, card.title).toContain(card.body);
    }
    for (const { q, a } of copy.faq.items) expect(md, q).toContain(`\n### ${q}\n\n${a}\n`);
    expect(md).toContain("    docker run prune\n");
  }
});

test("its links are absolute, and it holds no markup", () => {
  const md = landingMarkdown(landing(true), SITE, LINKS);
  expect(md).toContain("[Open your board](https://prune.example/app/)");
  expect(md).toContain("[Terms](https://prune.example/terms/)");
  expect(md).toContain("[Privacy](https://prune.example/privacy/)");
  expect(md).toContain("(https://example.test/src)");
  expect(md).not.toMatch(/<[a-z/]/i);
});

test("without sync the markdown copy promises no sync either", () => {
  const md = landingMarkdown(landing(false), SITE, LINKS);
  for (const word of ["sync", "Recovery Kit", "end-to-end"]) expect(md, word).not.toContain(word);
});

test("llms.txt names prune, says what it is in one quote, and links the pages", () => {
  const copy = landing(true);
  const txt = llmsTxt(copy, SITE, LINKS.source);
  expect(txt.startsWith(`# prune\n\n> ${copy.description}\n`)).toBe(true);
  for (const link of [
    "(https://prune.example/index.md)",
    "(https://prune.example/privacy/)",
    "(https://prune.example/terms/)",
    "(https://prune.example/app/)",
    "(https://example.test/src)",
  ])
    expect(txt, link).toContain(link);
  expect(txt).not.toContain("/agents/");
});

test("llms.txt lists the agents page only in a build that has one", () => {
  const txt = llmsTxt(landing(true), SITE, LINKS.source, "1.2.3");
  expect(txt).toContain(
    "- [Agents](https://prune.example/agents/): connect an AI assistant with a local MCP server, version 1.2.3\n",
  );
});
