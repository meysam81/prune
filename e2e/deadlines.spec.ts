import { expect, seedBoard, test } from "./fixtures";
import { MSG } from "../src/board/lib/messages";
import { SCHEMA_VERSION } from "../src/board/lib/model";
import { newerDocText } from "../src/board/lib/test-fixtures";

const STAMP = "2026-12-01T09:00:00.000Z";

const seed = () => ({
  schemaVersion: SCHEMA_VERSION,
  projects: [{ id: "inbox", name: "Inbox", createdAt: STAMP, updatedAt: STAMP, deletedAt: null }],
  purged: [],
  tasks: [],
});

test("a second tab's newer board puts this tab in read-only and nothing is dropped", async ({
  context,
}) => {
  const a = await context.newPage();
  await a.goto("/app/");
  await a.evaluate((s) => localStorage.setItem("prune:board", s), JSON.stringify(seed()));
  await a.reload();
  await expect(a.getByLabel("New task")).toBeEnabled();

  const newer = newerDocText();
  const b = await context.newPage();
  await b.goto("/app/");
  // Fires the real `storage` event in page A.
  await b.evaluate((s) => localStorage.setItem("prune:board", s), newer);

  await expect(a.getByRole("alert").filter({ hasText: MSG.newer })).toBeVisible();
  await expect(a.getByLabel("New task")).toBeDisabled();
  expect(await a.evaluate(() => localStorage.getItem("prune:board"))).toBe(newer);
  expect(
    await a.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(":damaged:"))),
  ).toEqual([]);
});

// Later than every seeded stamp, so no timestamp is ever in the board's future. The 800 ms date
// debounce and the midnight timer both run on this fake clock, held still until `runFor`.
const CLOCK = Date.parse("2026-12-02T12:00:00+02:00");
const ID = "6f1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c11";

function task(over = {}) {
  return {
    id: ID,
    projectId: "inbox",
    title: "renew passport",
    body: "",
    priority: null,
    status: "todo",
    createdAt: STAMP,
    updatedAt: STAMP,
    startedAt: null,
    completedAt: null,
    deletedAt: null,
    due: null,
    ...over,
  };
}

function doc(over = {}, more = []) {
  return {
    schemaVersion: SCHEMA_VERSION,
    projects: [{ id: "inbox", name: "Inbox", createdAt: STAMP, updatedAt: STAMP, deletedAt: null }],
    purged: [],
    tasks: [task(over), ...more],
  };
}

const stored = (page, id = ID) =>
  page.evaluate(
    (id) => JSON.parse(localStorage.getItem("prune:board")).tasks.find((t) => t.id === id),
    id,
  );

async function holdClock(page) {
  await page.clock.install({ time: CLOCK });
  await page.clock.pauseAt(CLOCK + 1000);
}

async function openPanel(page, name = "renew passport") {
  await page.getByRole("button", { name }).click();
  const panel = page.getByRole("dialog", { name: "Task" });
  await expect(panel).toBeVisible();
  return panel;
}

test.describe("the date field", () => {
  test.use({ locale: "en-US", timezoneId: "Europe/Tallinn" });

  test("probe: what Chromium emits for a date field (documentation)", async ({ page }) => {
    await page.setContent('<input id="d" type="date" max="9999-12-31">');
    await page.evaluate(() => {
      window.log = [];
      const el = document.getElementById("d");
      for (const t of ["input", "change"])
        el.addEventListener(t, () => window.log.push(`${t}:${el.value}`));
    });
    const d = page.locator("#d");
    await d.focus();
    const seen = [];
    for (const key of "12152027") {
      await page.keyboard.press(key);
      seen.push(await d.inputValue());
    }
    // Observed in Chromium: one complete date per keystroke once all three segments hold a
    // value; the year passes through 0002, 0020, 0202 before 2027. Nothing here is built on
    // anything but "a complete date arrives as a valid value".
    expect(seen.at(-1)).toBe("2027-12-15");
    expect(seen.every((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v))).toBe(true);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Backspace");
    expect(await d.inputValue()).toBe("");
    await d.evaluate((el) => (el.value = "275760-09-13"));
    expect(await d.inputValue()).toBe("275760-09-13");
  });

  test("Due date saves through editTask and survives a reload", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc());
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-20");
    await page.clock.runFor(799);
    expect((await stored(page)).due).toBeNull();
    await page.clock.runFor(1);
    const t = await stored(page);
    expect(t.due).toBe("2026-12-20");
    expect(t.updatedAt > STAMP).toBe(true);
    await page.reload();
    await expect((await openPanel(page)).getByLabel("Due date", { exact: true })).toHaveValue(
      "2026-12-20",
    );
  });

  test("typing 2027 key by key never nulls a saved date", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    const field = panel.getByLabel("Due date", { exact: true });
    await field.focus();
    for (const key of "12152027") {
      await page.keyboard.press(key);
      expect((await stored(page)).due).toBe("2026-12-20");
    }
    await page.clock.runFor(800);
    expect((await stored(page)).due).toBe("2027-12-15");
  });

  test("Backspace in each segment of a complete date never clears it", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    const field = panel.getByLabel("Due date", { exact: true });
    for (const tabs of [0, 1, 2]) {
      await field.focus();
      for (let i = 0; i < tabs; i++) await page.keyboard.press("Tab");
      await page.keyboard.press("Backspace");
      await page.clock.runFor(1000);
      expect((await stored(page)).due).toBe("2026-12-20");
      await field.blur();
      await expect(field).toHaveValue("2026-12-20");
    }
  });

  test("a value past year 9999 is refused", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).evaluate((el) => {
      el.value = "275760-09-13";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.clock.runFor(1000);
    expect((await stored(page)).due).toBe("2026-12-20");
  });

  test("Clear removes the date and keeps focus in the panel; undated, it is disabled", async ({
    page,
  }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    const clear = panel.getByRole("button", { name: "Clear due date" });
    await expect(clear).toBeEnabled();
    await clear.click();
    expect((await stored(page)).due).toBeNull();
    await expect(clear).toBeDisabled();
    await expect(panel.getByLabel("Due date", { exact: true })).toBeFocused();
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("");
  });

  test("Clear on an undated task is disabled and updatedAt does not move", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc());
    const panel = await openPanel(page);
    await expect(panel.getByRole("button", { name: "Clear due date" })).toBeDisabled();
    expect((await stored(page)).updatedAt).toBe(STAMP);
  });

  test("filling the same date again does not move updatedAt", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-20");
    await page.clock.runFor(1000);
    expect((await stored(page)).updatedAt).toBe(STAMP);
  });

  test("a title and a date typed together, then Esc, save both and leave the notes alone", async ({
    page,
  }) => {
    await holdClock(page);
    await seedBoard(page, doc({ body: "keep me" }));
    const panel = await openPanel(page);
    await panel.getByLabel("Title").fill("renew the passport");
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    const t = await stored(page);
    expect(t).toMatchObject({ title: "renew the passport", due: "2026-12-24", body: "keep me" });
  });

  test("the field stays enabled on a done task", async ({ page }) => {
    await holdClock(page);
    await seedBoard(
      page,
      doc({ status: "done", completedAt: STAMP, startedAt: STAMP, due: "2026-12-20" }),
    );
    const panel = await openPanel(page);
    await expect(panel.getByLabel("Due date", { exact: true })).toBeEnabled();
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-22");
    await page.clock.runFor(800);
    expect((await stored(page)).due).toBe("2026-12-22");
  });

  test("the field is disabled once the task is deleted elsewhere", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc());
    const panel = await openPanel(page);
    await page.evaluate(() => {
      const d = JSON.parse(localStorage.getItem("prune:board"));
      d.tasks[0].deletedAt = "2026-12-02T09:30:00.000Z";
      d.tasks[0].updatedAt = "2026-12-02T09:30:00.000Z";
      const next = JSON.stringify(d);
      localStorage.setItem("prune:board", next);
      window.dispatchEvent(new StorageEvent("storage", { key: "prune:board" }));
    });
    await expect(panel.getByLabel("Due date", { exact: true })).toBeDisabled();
    await expect(panel.getByRole("button", { name: "Clear due date" })).toBeDisabled();
  });
});
