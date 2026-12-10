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

test.describe("the board's header controls", () => {
  const select = (page) => page.getByLabel("Project", { exact: true });
  const projects = (page) => page.getByRole("button", { name: "Projects", exact: true });

  test("they share one 8px gap and end at the right edge", async ({ page }) => {
    await page.goto("/app/");
    const s = (await select(page).boundingBox())!;
    const p = (await projects(page).boundingBox())!;
    expect(Math.abs(p.x - (s.x + s.width) - 8)).toBeLessThan(1);
    const right = await page
      .locator("main")
      .evaluate(
        (m) => m.getBoundingClientRect().right - parseFloat(getComputedStyle(m).paddingRight),
      );
    expect(Math.abs(p.x + p.width - right)).toBeLessThan(1);
  });

  test("the word Project is kept for screen readers only", async ({ page }) => {
    await page.goto("/app/");
    // Playwright counts a 1px box as visible, so the class is the assertion.
    await expect(page.locator('label[for="project-picker"]')).toHaveClass(/sr-only/);
    await expect(select(page)).toBeVisible();
  });

  test("on a phone they take a second row and the select takes the free width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/app/");
    const brand = (await brandOf(page).boundingBox())!;
    const s = (await select(page).boundingBox())!;
    const p = (await projects(page).boundingBox())!;
    expect(s.y).toBeGreaterThanOrEqual(brand.y + brand.height);
    expect(Math.abs(p.y - s.y)).toBeLessThan(1);
    expect(s.width).toBeGreaterThanOrEqual(150);
  });

  test("a 60-character project name does not scroll a 320px window sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/app/");
    await projects(page).click();
    await page.getByLabel("New project").fill("p".repeat(60));
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await select(page).selectOption({ label: "p".repeat(60) });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
});
