import { expect, test } from "vitest";
import { sitemapXml } from "./sitemap";

test("one url element per page, with its date when there is one", () => {
  const xml = sitemapXml([
    { loc: "https://prune.example/", lastmod: "2026-12-10T10:00:00+02:00" },
    { loc: "https://prune.example/terms/" },
  ]);
  expect(xml).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      "  <url><loc>https://prune.example/</loc><lastmod>2026-12-10T10:00:00+02:00</lastmod></url>\n" +
      "  <url><loc>https://prune.example/terms/</loc></url>\n" +
      "</urlset>\n",
  );
});

test("an address is escaped for XML", () => {
  expect(sitemapXml([{ loc: "https://prune.example/a?b=1&c=<2>" }])).toContain(
    "<loc>https://prune.example/a?b=1&amp;c=&lt;2&gt;</loc>",
  );
});
