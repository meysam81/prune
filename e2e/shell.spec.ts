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

test.describe("while the board loads, with scripts off", () => {
  test.use({ javaScriptEnabled: false });

  test("the header, the board's outline and the footer are there", async ({ page }) => {
    await page.goto("/app/");
    const outline = page.locator('[aria-busy="true"]');
    await expect(outline).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("Loading your board…");
    await expect(outline.locator(".sk-column")).toHaveCount(3);
    await expect(brandOf(page)).toHaveAttribute("href", "/");
    await expect(
      page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }),
    ).toBeVisible();
  });

  test("reduced motion stills the shimmer", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/app/");
    const block = page.locator('[aria-busy="true"] .sk').first();
    expect(await block.evaluate((el) => getComputedStyle(el, "::after").animationName)).toBe(
      "none",
    );
  });
});

test("the outline goes when the board arrives", async ({ page }) => {
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator("#header-tools .sk").first()).toBeHidden();
});

for (const width of [390, 1280]) {
  test(`at ${width}px the page does not jump when the board replaces its outline`, async ({
    browser,
  }) => {
    const top = async (javaScriptEnabled: boolean) => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        javaScriptEnabled,
      });
      const page = await context.newPage();
      await page.goto("/app/");
      if (javaScriptEnabled)
        await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeVisible();
      else await expect(page.locator("#header-tools .sk").first()).toBeVisible();
      const y = (await page.locator("main").boundingBox())!.y;
      await context.close();
      return y;
    };
    expect(Math.abs((await top(false)) - (await top(true)))).toBeLessThan(1);
  });
}

for (const width of [390, 1280]) {
  test(`at ${width}px the columns stay where the outline drew them`, async ({ browser }) => {
    // `main` cannot move: what jumps is the content inside it, so the first column is measured.
    const top = async (javaScriptEnabled: boolean) => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        javaScriptEnabled,
      });
      const page = await context.newPage();
      await page.goto("/app/");
      const column = javaScriptEnabled
        ? page.getByRole("region", { name: /^Todo/ })
        : page.locator(".sk-column").first();
      await expect(column).toBeVisible();
      const y = (await column.boundingBox())!.y;
      await context.close();
      return y;
    };
    expect(Math.abs((await top(false)) - (await top(true)))).toBeLessThanOrEqual(8);
  });
}
