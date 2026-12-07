import { expect, seedBoard, test } from "./fixtures";

const STAMP = "2026-12-01T09:00:00.000Z";

function task(over) {
  return {
    id: crypto.randomUUID(),
    projectId: "inbox",
    title: "Task",
    body: "",
    priority: null,
    status: "todo",
    createdAt: STAMP,
    updatedAt: STAMP,
    startedAt: null,
    completedAt: null,
    deletedAt: null,
    ...over,
  };
}

function doc(tasks) {
  return {
    schemaVersion: 1,
    projects: [{ id: "inbox", name: "Inbox", createdAt: STAMP, updatedAt: STAMP, deletedAt: null }],
    tasks,
  };
}

const column = (page, name) => page.getByRole("region", { name: new RegExp(`^${name}`) });
// Later than STAMP, so the board never sees a timestamp in its future.
const CLOCK = Date.parse("2026-12-02T09:00:00.000Z");

test("an empty board shows the three empty states", async ({ page }) => {
  await page.goto("/app/");
  await expect(page.getByText("Nothing here. Add a task above.")).toBeVisible();
  await expect(page.getByText("Drag a task here when you start it.")).toBeVisible();
  await expect(page.getByText("Finished tasks land here.")).toBeVisible();
});

test("a p1 prefix sets the priority and the input stays focused", async ({ page }) => {
  await page.goto("/app/");
  const input = page.getByLabel("New task");
  await input.fill("p1 call the bank");
  await input.press("Enter");
  const card = column(page, "Todo").getByRole("article");
  await expect(card.getByRole("button", { name: "call the bank" })).toBeVisible();
  await expect(card.getByText("P1", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
});

test("the Add task button is disabled until the title is valid", async ({ page }) => {
  await page.goto("/app/");
  const add = page.getByRole("button", { name: "Add task" });
  await expect(add).toBeDisabled();
  await page.getByLabel("New task").fill("   ");
  await expect(add).toBeDisabled();
  await page.getByLabel("New task").fill("write tests");
  await expect(add).toBeEnabled();
});

test("n focuses the quick-add input from the body", async ({ page }) => {
  await page.goto("/app/");
  await expect(page.getByLabel("New task")).toBeVisible();
  await page.locator("body").press("n");
  await expect(page.getByLabel("New task")).toBeFocused();
});

test("a stale tab still keeps the other tab's task", async ({ context }) => {
  const a = await context.newPage();
  const b = await context.newPage();
  await b.addInitScript(() =>
    window.addEventListener("storage", (e) => e.stopImmediatePropagation(), true),
  );
  await a.goto("/app/");
  await b.goto("/app/");
  await a.getByLabel("New task").fill("a");
  await a.getByLabel("New task").press("Enter");
  await expect(column(a, "Todo").getByRole("button", { name: "a", exact: true })).toBeVisible();
  await b.getByLabel("New task").fill("b");
  await b.getByLabel("New task").press("Enter");
  await expect(column(b, "Todo").getByRole("button", { name: "b", exact: true })).toBeVisible();
  for (const p of [a, b]) {
    await p.reload();
    await expect(column(p, "Todo").getByRole("button", { name: "a", exact: true })).toBeVisible();
    await expect(column(p, "Todo").getByRole("button", { name: "b", exact: true })).toBeVisible();
  }
});

test("Hide done removes the Done column and survives a reload", async ({ page }) => {
  await seedBoard(
    page,
    doc([task({ title: "shipped", status: "done", startedAt: STAMP, completedAt: STAMP })]),
  );
  await expect(column(page, "Done")).toBeVisible();
  await page.getByLabel("Hide done").check();
  await expect(column(page, "Done")).toHaveCount(0);
  await page.reload();
  await expect(column(page, "Todo")).toBeVisible();
  await expect(column(page, "Done")).toHaveCount(0);
  await expect(page.getByLabel("Hide done")).toBeChecked();
});

test("the toolbar counts open and done tasks", async ({ page }) => {
  await seedBoard(page, doc([task({ title: "one" }), task({ title: "two", status: "doing" })]));
  await expect(page.getByText("All projects · 2 open · 0 done this week")).toBeVisible();
});

test("a 200-character title does not overflow a phone and the columns stack", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/");
  await page.getByLabel("New task").fill("x".repeat(200));
  await page.getByLabel("New task").press("Enter");
  await expect(column(page, "Todo").getByRole("article")).toHaveCount(1);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(fits).toBe(true);
  const tops = [];
  for (const name of ["Todo", "Doing", "Done"]) {
    const box = await column(page, name).boundingBox();
    tops.push(box);
  }
  expect(tops[1].y).toBeGreaterThanOrEqual(tops[0].y + tops[0].height);
  expect(tops[2].y).toBeGreaterThanOrEqual(tops[1].y + tops[1].height);
});

test("markup in a title renders as text and runs nothing", async ({ page }) => {
  const evil = "<img src=x onerror=alert(1)>";
  page.on("dialog", (d) => {
    throw new Error(`unexpected dialog: ${d.message()}`);
  });
  await page.goto("/app/");
  await page.getByLabel("New task").fill(evil);
  await page.getByLabel("New task").press("Enter");
  const title = column(page, "Todo").getByRole("article").getByRole("button", { name: evil });
  await expect(title).toHaveText(evil);
  await expect(page.locator("img[src=x]")).toHaveCount(0);
});

test("a delete by mouse keeps the scroll, and quick-add stays unfocused when the toast runs out", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: CLOCK });
  await page.clock.pauseAt(CLOCK + 1000);
  await seedBoard(
    page,
    doc(Array.from({ length: 12 }, (_, i) => task({ title: `Task ${i + 1}` }))),
  );
  const card = column(page, "Todo").getByRole("article").last();
  const title = await card.getByRole("button").first().textContent();
  await card.getByRole("button", { name: "Task actions" }).click();
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: title, exact: true })).toHaveCount(0);
  const undo = page.locator("[aria-live=polite]").getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();

  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await page.clock.runFor(5000);
  await expect(undo).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await expect(page.getByLabel("New task")).not.toBeFocused();
});
