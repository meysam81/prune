import { expect, test } from "@playwright/test";

// The sync build's landing page: the claims a build without sync must not make.
test("with sync the landing page says how sync keeps a board private", async ({ page }) => {
  await page.goto("/");
  const main = page.locator("main");
  await expect(main).toContainText(
    "Your tasks stay in your browser unless you turn on encrypted sync.",
  );
  await expect(main).toContainText(
    "Sync is end-to-end encrypted. The server keeps your board and cannot read it.",
  );
  await expect(main).toContainText("Change the same task on both and the newer edit wins.");
  await expect(page.locator("meta[name=description]")).toHaveAttribute(
    "content",
    /unless you turn on end-to-end encrypted sync\.$/,
  );
});

test("the landing page fits a 320px window", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(over).toBeLessThanOrEqual(0);
});

test("the board's link preview does not say everything stays in the browser", async ({ page }) => {
  // True without sync, false with it: the board page's description must hold in both builds.
  await page.goto("/app/");
  for (const selector of ["meta[name=description]", 'meta[property="og:description"]'])
    await expect(page.locator(selector)).toHaveAttribute("content", /^(?!.*[Ee]verything stays)/);
});
