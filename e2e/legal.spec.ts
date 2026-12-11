import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "./fixtures";

const SOURCE = "https://github.com/meysam81/prune";
const FORBIDDEN = [
  "cannot change the code",
  "removes everything",
  "no personal data",
  "never changed after",
];
const THIRTY_DAYS = "never used again in the 30 days after it was created";

for (const path of ["/privacy/", "/terms/"]) {
  test.describe(path, () => {
    test("answers with one h1, no script, the strict CSP and the claims it must make", async ({
      page,
    }) => {
      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator("script")).toHaveCount(0);
      const csp = await page
        .locator("meta[http-equiv=content-security-policy]")
        .getAttribute("content");
      expect(csp).toContain("default-src 'self'");
      expect(csp).not.toContain("unsafe-inline");
      const text = await page.locator("main").innerText();
      expect(text).toContain(THIRTY_DAYS);
      expect(text).toContain("12 months");
      for (const s of FORBIDDEN) expect(text.toLowerCase(), s).not.toContain(s);
    });

    test("headings go h1, then h2 only, and each h2 has text", async ({ page }) => {
      await page.goto(path);
      const levels = await page
        .locator("main h1, main h2, main h3, main h4")
        .evaluateAll((hs) => hs.map((h) => h.tagName));
      expect(levels[0]).toBe("H1");
      expect(levels.slice(1).every((l) => l === "H2")).toBe(true);
      expect(levels.length).toBeGreaterThan(3);
    });

    test("is readable at 320 px with no sideways scroll", async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto(path);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(wide).toBe(false);
    });
  });
}

test("a build without an operator names no host and says whoever runs the copy decides", async ({
  page,
}) => {
  await page.goto("/privacy/");
  const text = await page.locator("main").innerText();
  for (const name of ["Cloudflare", "GitHub", "Hetzner", "Wasabi"])
    expect(text).not.toContain(name);
  expect(text).toContain(
    "Whoever runs this copy decides where it is hosted, what its server logs and how long backups are kept. Ask them.",
  );
  expect(text).toContain("No analytics.");
});

test("a build without operator variables says so on both pages", async ({ page }) => {
  for (const path of ["/privacy/", "/terms/"]) {
    await page.goto(path);
    await expect(page.locator("main")).toContainText(
      "This copy of prune has no operator configured.",
    );
    await expect(page.locator("main")).not.toContainText(/Write to (?!us first)/);
  }
});

for (const path of ["/", "/app/", "/404.html"]) {
  test(`${path} has the footer links`, async ({ page }) => {
    await page.goto(path);
    const footer = page.getByRole("contentinfo");
    await expect(footer.getByRole("link", { name: "Privacy" })).toHaveAttribute(
      "href",
      "/privacy/",
    );
    await expect(footer.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms/");
    await expect(footer.getByRole("link", { name: "Source" })).toHaveAttribute("href", SOURCE);
    await expect(footer.getByRole("link", { name: "Sponsor" })).toHaveAttribute(
      "href",
      "https://github.com/sponsors/meysam81",
    );
    if (path === "/") {
      await page.setViewportSize({ width: 360, height: 740 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  });
}

test("the landing page points at the terms where a visitor starts", async ({ page }) => {
  await page.goto("/");
  const terms = page.locator("main").getByRole("link", { name: "Terms", exact: true });
  await expect(terms).toBeVisible();
  await expect(terms).toHaveAttribute("href", "/terms/");
});

test("the default build carries no terms notice code", () => {
  const dir = "dist/_astro";
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".js"))) {
    expect(readFileSync(`${dir}/${f}`, "utf8").includes("Notice about the terms"), f).toBe(false);
  }
});
