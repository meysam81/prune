import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { buildSite, OPERATOR, readBuilt, removeBuilds } from "./test-build";

// Only a build that names its operator asks to be found: a self-hosted copy (the Docker image)
// would otherwise put the same landing page on every host that runs it.
const ORIGIN = "http://localhost:4321";
const NOINDEX = '<meta name="robots" content="noindex"';

afterAll(removeBuilds);

describe("what search engines are told, by build", () => {
  test("a build that names an operator is indexable: a sitemap, an open robots.txt", () => {
    const out = buildSite(OPERATOR);
    const home = readBuilt(out, "index.html");
    expect(home).not.toContain('name="robots"');
    expect(home).toContain('<link rel="sitemap" href="/sitemap.xml"');
    // The board is never indexed, whoever runs it.
    expect(readBuilt(out, "app/index.html")).toContain(NOINDEX);

    const robots = readBuilt(out, "robots.txt");
    expect(robots).not.toContain("Disallow");
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);

    // Every page Astro built that does not ask to stay out: found, not listed by hand.
    const map = readBuilt(out, "sitemap.xml");
    expect(map.match(/<loc>[^<]+<\/loc>/g)).toEqual(
      ["/", "/privacy/", "/terms/"].map((path) => `<loc>${ORIGIN}${path}</loc>`),
    );
    // From the last commit that touched each page, not from the build's clock.
    expect(map.match(/<lastmod>\d{4}-\d{2}-\d{2}T/g)).toHaveLength(3);
  }, 120_000);

  test("a build without an operator asks not to be indexed and ships no sitemap", () => {
    const out = buildSite({});
    for (const page of ["index.html", "privacy/index.html", "terms/index.html", "app/index.html"])
      expect(readBuilt(out, page), page).toContain(NOINDEX);
    expect(readBuilt(out, "index.html")).not.toContain('rel="sitemap"');
    expect(readBuilt(out, "robots.txt")).toBe(
      "User-agent: *\nDisallow: /index.md\nDisallow: /llms.txt\n",
    );
    expect(existsSync(join(out, "sitemap.xml"))).toBe(false);
  }, 120_000);
});
