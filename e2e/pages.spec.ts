import { expect, test } from "./fixtures";

const PAGES = ["/", "/app/", "/404.html"];

test("home links to the board", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Open the board" })).toHaveAttribute("href", "/app/");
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
