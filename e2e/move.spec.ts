import { expect, test } from "./fixtures";

const column = (page, name) => page.getByRole("region", { name: new RegExp(`^${name}`) });
const undoButton = (page) =>
  page.locator("[aria-live=polite]").getByRole("button", { name: "Undo" });
const CLOCK = Date.parse("2026-12-02T09:00:00.000Z");

async function addTask(page, title) {
  await page.goto("/app/");
  const input = page.getByLabel("New task");
  await input.fill(title);
  await input.press("Enter");
  await expect(column(page, "Todo").getByRole("button", { name: title })).toBeVisible();
}

test("a card moves by drag and by the actions menu, and stays moved after a reload", async ({
  page,
}) => {
  await addTask(page, "call the bank");
  await column(page, "Todo").getByRole("article").dragTo(column(page, "Doing"));
  await expect(column(page, "Doing").getByRole("button", { name: "call the bank" })).toBeVisible();

  const actions = column(page, "Doing").getByRole("button", { name: "Task actions" });
  await actions.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move to Todo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(column(page, "Todo").getByRole("button", { name: "call the bank" })).toBeVisible();
  await expect(column(page, "Todo").getByRole("button", { name: "Task actions" })).toBeFocused();

  await page.reload();
  await expect(column(page, "Todo").getByRole("button", { name: "call the bank" })).toBeVisible();
});

test("the menu lists the other columns, Open and Delete, and Esc closes it", async ({ page }) => {
  await addTask(page, "water the plants");
  const actions = page.getByRole("button", { name: "Task actions" });
  await expect(actions).toHaveAttribute("aria-expanded", "false");
  await actions.click();
  await expect(actions).toHaveAttribute("aria-expanded", "true");
  const items = page.locator("article [data-menu-item]");
  await expect(items).toHaveText(["Move to Doing", "Move to Done", "Open", "Delete"]);
  await page.keyboard.press("Escape");
  await expect(items).toHaveCount(0);
  await expect(actions).toBeFocused();
  await expect(actions).toHaveAttribute("aria-expanded", "false");
});

test("a click outside closes the menu", async ({ page }) => {
  await addTask(page, "water the plants");
  await page.getByRole("button", { name: "Task actions" }).click();
  await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
  await page.getByRole("heading", { name: /^Done/ }).click();
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
});

test("deleting from the menu shows a toast, Undo restores the card, and a reload keeps it", async ({
  page,
}) => {
  await addTask(page, "renew passport");
  await page.getByRole("button", { name: "Task actions" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Task deleted.")).toBeVisible();
  await expect(column(page, "Todo").getByRole("button", { name: "renew passport" })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(column(page, "Todo").getByRole("button", { name: "renew passport" })).toBeVisible();
  await page.reload();
  await expect(column(page, "Todo").getByRole("button", { name: "renew passport" })).toBeVisible();
});

test("a keyboard delete from the menu focuses Undo, and Undo hands focus to quick-add", async ({
  page,
}) => {
  // Held still, so the 5 s toast can't run out while the keys are pressed.
  await page.clock.install({ time: CLOCK });
  await page.clock.pauseAt(CLOCK + 1000);
  await addTask(page, "renew passport");
  const card = column(page, "Todo").getByRole("article");
  await card.getByRole("button", { name: "Task actions" }).focus();
  await page.keyboard.press("Enter");
  await expect(card.getByRole("button", { name: "Move to Doing" })).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
  await expect(card.getByRole("button", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(column(page, "Todo").getByRole("article")).toHaveCount(0);
  await expect(undoButton(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(column(page, "Todo").getByRole("button", { name: "renew passport" })).toBeVisible();
  await expect(undoButton(page)).toHaveCount(0);
  await expect(page.getByLabel("New task")).toBeFocused();
});
