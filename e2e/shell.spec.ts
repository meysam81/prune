import { expect, test } from "./fixtures";

const PAGES = ["/", "/app/", "/privacy/", "/terms/", "/404.html"];

const brandOf = (page) => page.getByRole("banner").getByRole("link", { name: "prune, home" });

/** The x where an element's content starts: its box plus its left padding. */
const contentLeft = (locator) =>
  locator.evaluate(
    (el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft),
  );

for (const path of PAGES) {
  test(`${path}: the logo links home, and header, main and footer share a left edge`, async ({
    page,
  }) => {
    await page.goto(path);
    const brand = brandOf(page);
    await expect(brand).toHaveAttribute("href", "/");
    const left = (await brand.boundingBox())!.x;
    const foot = page.getByRole("contentinfo").locator("> :first-child");
    expect(Math.abs((await foot.boundingBox())!.x - left)).toBeLessThan(1);
    expect(Math.abs((await contentLeft(page.locator("main"))) - left)).toBeLessThan(1);
  });
}

test("on a short page the footer sits at the bottom of the window", async ({ page }) => {
  await page.goto("/404.html");
  const box = (await page.getByRole("contentinfo").boundingBox())!;
  const height = page.viewportSize()!.height;
  expect(Math.abs(box.y + box.height - height)).toBeLessThan(1);
});

test("the board's controls live in the page header, and the page has one main", async ({
  page,
}) => {
  await page.goto("/app/");
  await expect(
    page.getByRole("banner").getByRole("button", { name: "Projects", exact: true }),
  ).toBeVisible();
  await expect(page.locator("main")).toHaveCount(1);
});
