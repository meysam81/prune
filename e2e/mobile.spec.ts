import { expect, fieldsUnder16px, test } from "./fixtures";

const btn = (page, name) => page.getByRole("button", { name, exact: true });
const openList = (page) => page.locator(".list:has([data-menu-item])");

/** The open menu lies inside the window, and the page has not grown sideways. */
async function expectInside(page) {
  await expect(openList(page)).toBeVisible();
  const box = (await openList(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(over).toBeLessThanOrEqual(0);
}

for (const width of [390, 320]) {
  // Before an export the "Not exported yet" pill sits beside Data; after one it is gone and
  // Data moves, so both states are checked.
  for (const exported of [false, true]) {
    test(`at ${width}px the menus stay inside the window ${exported ? "after an export" : "on a first run"}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/app/");
      await page.getByLabel("New task").fill("call the bank");
      await page.getByLabel("New task").press("Enter");
      await expect(page.getByText("Not exported yet")).toBeVisible();
      if (exported) {
        await btn(page, "Data").click();
        await Promise.all([page.waitForEvent("download"), btn(page, "Export").click()]);
        await expect(page.getByText("Not exported yet")).toHaveCount(0);
      }
      await btn(page, "Data").click();
      await expectInside(page);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Task actions" }).first().click();
      await expectInside(page);
    });
  }
}

test("with large text the Data menu still stays inside a 320px window", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/app/");
  // What a large minimum font size does: the labels do not wrap, so the list outgrows the window.
  await page.evaluate(() => document.documentElement.style.setProperty("--text-15", "44px"));
  await btn(page, "Data").click();
  // Only the menu is judged: at this size other controls outgrow a 320px window too.
  await expect(openList(page)).toBeVisible();
  const box = (await openList(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
});

test("with large text a card's menu in the first column stays inside a tablet window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto("/app/");
  await page.getByLabel("New task").fill("call the bank");
  await page.getByLabel("New task").press("Enter");
  await page.evaluate(() => document.documentElement.style.setProperty("--text-15", "44px"));
  // The Todo column is the leftmost: its card's menu opens leftwards from mid-window.
  await page.getByRole("button", { name: "Task actions" }).first().click();
  await expect(openList(page)).toBeVisible();
  const box = (await openList(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(768);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 800 } });

  test("a double tap does not zoom the page", async ({ page }) => {
    await page.goto("/app/");
    const action = await page.evaluate(
      () => getComputedStyle(document.documentElement).touchAction,
    );
    expect(action).toBe("manipulation");
  });

  test("no field is small enough for iOS to zoom in on focus", async ({ page }) => {
    await page.goto("/app/");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await page.getByLabel("New task").fill("call the bank");
    await page.getByLabel("New task").press("Enter");
    expect(await fieldsUnder16px(page)).toEqual([]);
    await btn(page, "call the bank").click();
    await expect(page.getByRole("dialog", { name: "Task" })).toBeVisible();
    expect(await fieldsUnder16px(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await btn(page, "Projects").click();
    await page.getByLabel("New project").fill("home");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    // Adding a project closes the dialog: open it again, now with a rename field in it.
    await btn(page, "Projects").click();
    await expect(page.getByLabel("Rename home")).toBeVisible();
    expect(await fieldsUnder16px(page)).toEqual([]);
  });
});
