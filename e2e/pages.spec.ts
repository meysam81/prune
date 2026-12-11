import { expect, test } from "./fixtures";

const PAGES = ["/", "/app/", "/404.html"];

test("the landing page says what you get in one heading, and where to start", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Free personal kanban board, no sign-up · prune");
  await expect(page.locator("meta[name=description]")).toHaveAttribute(
    "content",
    "A free personal kanban board in your browser. No account, no ads, open source. Your tasks stay on your device.",
  );
  const h1 = page.getByRole("heading", { level: 1 });
  await expect(h1).toHaveCount(1);
  await expect(h1).toContainText("Free personal kanban board");
  await expect(h1).toContainText("Know what to do next.");
  // Header, hero and closing: the same call three times.
  const calls = page.getByRole("link", { name: "Open your board" });
  await expect(calls).toHaveCount(3);
  for (const call of await calls.all()) await expect(call).toHaveAttribute("href", "/app/");
  const how = await page.getByRole("link", { name: "See how it works" }).getAttribute("href");
  expect(how).toMatch(/^#/);
  await expect(page.locator(how!)).toHaveCount(1);
});

test("the default build's landing page promises no sync and nothing prune lacks", async ({
  page,
}) => {
  await page.goto("/");
  const text = await page.locator("main").innerText();
  for (const word of ["sync", "Recovery Kit", "end-to-end", "offline"])
    expect(text.toLowerCase(), word).not.toContain(word.toLowerCase());
  await expect(page.locator("#private li")).toHaveCount(3);
});

test("the structured data parses and matches the questions on the page", async ({ page }) => {
  await page.goto("/");
  // One linked graph: the site, the app and the page with its questions.
  const scripts = page.locator('script[type="application/ld+json"]');
  await expect(scripts).toHaveCount(1);
  const graph = JSON.parse((await scripts.textContent())!)["@graph"];
  const node = (type: string) => graph.find((n) => [n["@type"]].flat().includes(type));
  const site = node("WebSite");
  const app = node("SoftwareApplication");
  expect(app.offers.price).toBe("0");
  expect(app).not.toHaveProperty("aggregateRating");
  expect(app.sameAs).toEqual(["https://github.com/meysam81/prune"]);
  // This build names no operator: no publisher is invented.
  expect(node("Organization")).toBeUndefined();
  expect(site).not.toHaveProperty("publisher");
  const faq = node("FAQPage");
  expect(faq.isPartOf).toEqual({ "@id": site["@id"] });
  expect(faq.about).toEqual({ "@id": app["@id"] });
  const shown = page.locator("#questions details");
  await expect(shown).toHaveCount(7);
  expect(faq.mainEntity).toHaveLength(7);
  // Every question in the data is a question a visitor can read.
  for (const [i, entry] of faq.mainEntity.entries()) {
    await expect(shown.nth(i).locator("summary")).toHaveText(entry.name);
    await expect(shown.nth(i).locator("p")).toHaveText(entry.acceptedAnswer.text);
  }
});

test("the board page is noindex", async ({ page }) => {
  await page.goto("/app/");
  await expect(page.locator("meta[name=robots][content=noindex]")).toHaveCount(1);
});

for (const path of PAGES) {
  test(`${path} ships a strict CSP`, async ({ page }) => {
    await page.goto(path);
    const csp = await page
      .locator("meta[http-equiv=content-security-policy]")
      .getAttribute("content");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("unsafe-inline");
  });
}

test("the board canonical URL is absolute", async ({ page }) => {
  await page.goto("/app/");
  const href = await page.locator("link[rel=canonical]").getAttribute("href");
  expect(href).toMatch(/^https?:\/\/.+\/app\/$/);
});

test("an unknown path returns the 404 page", async ({ request }) => {
  const res = await request.get("/does-not-exist/");
  expect(res.status()).toBe(404);
  expect(await res.text()).toContain("Back to prune");
});

test("self-hosted fonts load under the CSP", async ({ page }) => {
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const out: { family: string; statuses: string[] }[] = [];
    for (const name of ["--font-figtree", "--font-dm-mono"]) {
      const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
      const family = raw
        .split(",")[0]
        .trim()
        .replace(/^["']|["']$/g, "");
      const faces = await document.fonts.load(`16px "${family}"`);
      out.push({ family, statuses: faces.map((f) => f.status) });
    }
    return out;
  });
  for (const { family, statuses } of results) {
    expect(statuses.length, family).toBeGreaterThan(0);
    expect(
      statuses.every((s) => s === "loaded"),
      family,
    ).toBe(true);
  }
});

test("the priority chips in the landing page's pictures keep the board's colours", async ({
  page,
}) => {
  await page.goto("/");
  // A page rule named like the chip's own class once repainted the chips it contains.
  const colour = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await colour(".vignette .chip--p0")).toBe(await colour(".preview .chip--p0"));
  expect(await colour(".vignette .chip--p1")).toBe(await colour(".preview .chip--p1"));
});

for (const path of ["/", "/privacy/", "/app/"]) {
  test(`${path} carries social preview tags with an absolute image`, async ({ page }) => {
    await page.goto(path);
    const meta = (key: string) =>
      page.locator(`meta[property="${key}"], meta[name="${key}"]`).getAttribute("content");
    expect(await meta("og:image")).toMatch(/^https?:\/\/.+\/og\.png$/);
    expect(await meta("og:title")).toBe(await page.title());
    expect(await meta("og:description")).toBe(await meta("description"));
    expect(await meta("og:url")).toBe(
      await page.locator("link[rel=canonical]").getAttribute("href"),
    );
    expect(await meta("og:type")).toBe("website");
    expect(await meta("twitter:card")).toBe("summary_large_image");
  });
}

test("the social image is a PNG the site serves", async ({ request }) => {
  const res = await request.get("/og.png");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("image/png");
  // 1200 by 630, read from the PNG header.
  const body = await res.body();
  expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([1200, 630]);
  expect(body.length).toBeLessThan(150_000);
});

test("the default build, which names no operator, asks not to be indexed", async ({
  page,
  request,
}) => {
  // The pages stay readable so a crawler sees their noindex; the text copies are closed.
  expect(await (await request.get("/robots.txt")).text()).toBe(
    "User-agent: *\nDisallow: /index.md\nDisallow: /llms.txt\n",
  );
  expect((await request.get("/sitemap.xml")).status()).toBe(404);
  for (const path of ["/", "/privacy/"]) {
    await page.goto(path);
    await expect(page.locator("meta[name=robots][content=noindex]")).toHaveCount(1);
    await expect(page.locator("link[rel=sitemap]")).toHaveCount(0);
  }
});

test("the landing page has a markdown copy and an llms.txt for programs that read", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.locator('link[rel=alternate][type="text/markdown"]')).toHaveAttribute(
    "href",
    "/index.md",
  );
  const md = await request.get("/index.md");
  expect(md.status()).toBe(200);
  const text = await md.text();
  expect(text.startsWith("# Free personal kanban board: Know what to do next.\n")).toBe(true);
  // The same seven questions a visitor reads.
  for (const q of await page.locator("#questions summary").allTextContents())
    expect(text, q).toContain(`### ${q}`);
  const llms = await request.get("/llms.txt");
  expect(llms.status()).toBe(200);
  expect((await llms.text()).startsWith("# prune\n\n> ")).toBe(true);
});

test("the social image says its size and what it shows, and iOS gets an icon", async ({
  page,
  request,
}) => {
  await page.goto("/");
  const meta = (key: string) => page.locator(`meta[property="${key}"]`).getAttribute("content");
  expect(await meta("og:image:width")).toBe("1200");
  expect(await meta("og:image:height")).toBe("630");
  expect(await meta("og:image:alt")).toContain("Know what to do next.");
  expect(await meta("og:site_name")).toBe("prune");
  await expect(page.locator("link[rel=apple-touch-icon]")).toHaveAttribute(
    "href",
    "/apple-touch-icon.png",
  );
  const icon = await (await request.get("/apple-touch-icon.png")).body();
  expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([180, 180]);
});

test("the landing page fits a 320px window", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(over).toBeLessThanOrEqual(0);
});
