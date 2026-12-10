import { readFile } from "node:fs/promises";
import { expect, fillStorage, freeStorage, seedBoard, test } from "./fixtures";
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

  test("the field and Clear are disabled once a dated task is deleted elsewhere", async ({
    page,
  }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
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

  const OTHER = "8b2d4c1a-3b5f-4e6d-8a7c-1f0b2e3d4c66";
  const other = (over = {}) => task({ id: OTHER, title: "other task", ...over });

  /** The year segment is the third: month, day, year. */
  async function typeInYear(page, panel, digits) {
    await panel.getByLabel("Due date", { exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(digits);
  }

  /** A task switch while the panel is open, as a programmatic click on another card does. */
  const switchTo = (page, name) =>
    page.getByRole("button", { name, exact: true }).evaluate((el) => el.click());

  // A browser reports a half-typed year as a complete date ("1" is 0001-12-20): it must not
  // replace a saved date however the panel is left.
  for (const digits of ["1", "20", "202"]) {
    for (const exit of ["Escape", "Close", "a task switch"]) {
      test(`year "${digits}" typed, then ${exit}: the saved date and updatedAt stay`, async ({
        page,
      }) => {
        await holdClock(page);
        await seedBoard(page, {
          ...doc({ due: "2026-12-20" }),
          tasks: [task({ due: "2026-12-20" }), other()],
        });
        const panel = await openPanel(page);
        await typeInYear(page, panel, digits);
        if (exit === "Escape") await page.keyboard.press("Escape");
        else if (exit === "Close") await panel.getByRole("button", { name: "Close" }).click();
        else await switchTo(page, "other task");
        await page.clock.runFor(1000);
        const t = await stored(page);
        expect(t.due).toBe("2026-12-20");
        expect(t.updatedAt).toBe(STAMP);
      });
    }
  }

  test("typing all four digits of the year still saves", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    await typeInYear(page, panel, "2027");
    await page.clock.runFor(800);
    expect((await stored(page)).due).toBe("2027-12-20");
  });

  test("a stored year below 1000 is shown, and Clear still works", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "0500-03-04" }));
    const panel = await openPanel(page);
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("0500-03-04");
    await panel.getByRole("button", { name: "Clear due date" }).click();
    expect((await stored(page)).due).toBeNull();
  });

  test("the field's max is 9999-12-31", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc());
    const panel = await openPanel(page);
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveAttribute(
      "max",
      "9999-12-31",
    );
  });

  test("Clear while only a draft exists writes nothing and drops the draft", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc());
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await panel.getByRole("button", { name: "Clear due date" }).click();
    await page.clock.runFor(1000);
    const t = await stored(page);
    expect(t.due).toBeNull();
    expect(t.updatedAt).toBe(STAMP);
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("");
  });

  test("a draft survives a re-render of the panel", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await panel.getByLabel("Priority").selectOption("2");
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2026-12-24");
  });

  test("Delete task saves the pending date first, so Undo brings it back", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, doc());
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await panel.getByRole("button", { name: "Delete task" }).click();
    const t = await stored(page);
    expect(t.deletedAt).not.toBeNull();
    expect(t.due).toBe("2026-12-24");
  });

  test("a task switch saves the pending date and shows the other task's own date", async ({
    page,
  }) => {
    await holdClock(page);
    await seedBoard(page, { ...doc(), tasks: [task(), other({ due: "2026-12-22" })] });
    const panel = await openPanel(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await switchTo(page, "other task");
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2026-12-22");
    await page.clock.runFor(1000);
    expect((await stored(page)).due).toBe("2026-12-24");
    expect((await stored(page, OTHER)).due).toBe("2026-12-22");
    expect((await stored(page, OTHER)).updatedAt).toBe(STAMP);
  });

  test("a date whose save failed does not follow the user to the next task", async ({ page }) => {
    await holdClock(page);
    await seedBoard(page, { ...doc(), tasks: [task(), other({ due: "2026-12-22" })] });
    const panel = await openPanel(page);
    await fillStorage(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await switchTo(page, "other task");
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2026-12-22");
    await freeStorage(page);
    await page.clock.runFor(1000);
    expect((await stored(page, OTHER)).due).toBe("2026-12-22");
    expect((await stored(page)).due).toBeNull();
  });

  test("a save that fails keeps the date in the field and lands once storage frees up", async ({
    page,
  }) => {
    await holdClock(page);
    await seedBoard(page, doc({ due: "2026-12-20" }));
    const panel = await openPanel(page);
    await fillStorage(page);
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await page.clock.runFor(800);
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("2026-12-24");
    await freeStorage(page);
    expect((await stored(page)).due).toBe("2026-12-20");
    await page.keyboard.press("Escape");
    expect((await stored(page)).due).toBe("2026-12-24");
  });
});

const UUIDS = [1, 2, 3, 4, 5, 6].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

/** One task per chip kind, titles that name the kind. Today is 2026-12-15. */
function chipBoard() {
  const [a, b, c, d, e, f] = UUIDS;
  const mk = (id, title, over) => task({ id, title, ...over });
  return doc({ id: a, title: "due today", due: "2026-12-15" }, [
    mk(b, "due tomorrow", { due: "2026-12-16" }),
    mk(c, "due 20 Dec", { due: "2026-12-20" }),
    mk(d, "due next year", { due: "2027-01-02" }),
    mk(e, "overdue one", { due: "2026-12-14" }),
    mk(f, "done one", {
      due: "2026-12-14",
      status: "done",
      startedAt: STAMP,
      completedAt: STAMP,
    }),
  ]);
}

const chipOf = (page, title) =>
  page.locator(`[data-task-id="${chipBoardIds[title]}"] [data-due-kind]`);
const chipBoardIds = {
  "due today": UUIDS[0],
  "due tomorrow": UUIDS[1],
  "due 20 Dec": UUIDS[2],
  "due next year": UUIDS[3],
  "overdue one": UUIDS[4],
  "done one": UUIDS[5],
};

test.describe("the chip", () => {
  test.use({ locale: "en-GB", timezoneId: "Europe/Tallinn" });

  test("reads Today, Tomorrow, 20 Dec, 2 Jan 2027 and Overdue, each with its screen-reader text", async ({
    page,
  }) => {
    await page.clock.install({ time: Date.parse("2026-12-15T10:00:00+02:00") });
    await seedBoard(page, chipBoard());
    const want = [
      ["due today", "today", "Due Today"],
      ["due tomorrow", "tomorrow", "Due Tomorrow"],
      ["due 20 Dec", "date", "Due 20 Dec"],
      ["due next year", "date", "Due 2 Jan 2027"],
      ["overdue one", "overdue", "Overdue, due 14 Dec"],
    ];
    for (const [title, kind, text] of want) {
      const chip = chipOf(page, title);
      await expect(chip).toHaveAttribute("data-due-kind", kind);
      await expect(chip).toHaveText(text);
    }
    // The word, not the colour, says overdue.
    await expect(chipOf(page, "overdue one")).toContainText("Overdue");
  });

  test("a page restored from the back-forward cache re-reads the day", async ({ page }) => {
    await page.clock.install({ time: Date.parse("2026-12-15T10:00:00+02:00") });
    await seedBoard(page, chipBoard());
    await expect(chipOf(page, "due today")).toHaveAttribute("data-due-kind", "today");
    // The page slept in the cache over midnight; only `pageshow` tells it it is back.
    await page.clock.setSystemTime(Date.parse("2026-12-16T10:00:00+02:00"));
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    await expect(chipOf(page, "due today")).toHaveAttribute("data-due-kind", "overdue");
  });

  test("a done task shows only its muted date, never Overdue", async ({ page }) => {
    await page.clock.install({ time: Date.parse("2026-12-15T10:00:00+02:00") });
    await seedBoard(page, chipBoard());
    const chip = chipOf(page, "done one");
    await expect(chip).toHaveAttribute("data-due-kind", "done");
    await expect(chip).toHaveText("Due 14 Dec");
    await expect(page.locator(`[data-task-id="${UUIDS[5]}"]`)).not.toContainText("Overdue");
  });

  test("moving a task to Done turns its Overdue chip into a muted date", async ({ page }) => {
    await page.clock.install({ time: Date.parse("2026-12-15T10:00:00+02:00") });
    await seedBoard(page, chipBoard());
    const card = page.locator(`[data-task-id="${UUIDS[4]}"]`);
    await card.getByRole("button", { name: "Task actions" }).click();
    await page.getByRole("button", { name: "Move to Done" }).click();
    await expect(chipOf(page, "overdue one")).toHaveAttribute("data-due-kind", "done");
    await expect(chipOf(page, "overdue one")).not.toContainText("Overdue");
  });

  test.describe("west of UTC", () => {
    test.use({ timezoneId: "America/Los_Angeles" });
    test("at 23:30 a task due the 15th says Tomorrow, and Today after midnight, with no reload", async ({
      page,
    }) => {
      // Held before anything loads: a clock that runs while the page seeds can pass the target.
      await page.clock.install({ time: Date.parse("2026-12-14T23:30:00-08:00") });
      await page.clock.pauseAt(Date.parse("2026-12-14T23:30:05-08:00"));
      await seedBoard(page, chipBoard());
      const chip = chipOf(page, "due today"); // due 2026-12-15
      await expect(chip).toHaveAttribute("data-due-kind", "tomorrow");
      await expect(chipOf(page, "overdue one")).toHaveAttribute("data-due-kind", "today");
      await page.clock.runFor(30 * 60 * 1000);
      await expect(chip).toHaveAttribute("data-due-kind", "today");
      await expect(chipOf(page, "due tomorrow")).toHaveAttribute("data-due-kind", "tomorrow");
      await expect(chipOf(page, "overdue one")).toHaveAttribute("data-due-kind", "overdue");
    });
  });
});

test.describe("the reminder", () => {
  test.use({ locale: "en-GB", timezoneId: "Europe/Tallinn" });
  const EVE = Date.parse("2026-12-15T23:59:00+02:00");
  const D = (n) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
  const mk = (n, title, over = {}) => task({ id: D(n), title, ...over });
  const btn = (page, name) => page.getByRole("button", { name, exact: true });
  const prefs = (page) =>
    page.evaluate(() => JSON.parse(localStorage.getItem("prune:prefs") ?? "{}"));

  async function start(page, tasks) {
    // Held before anything loads: a clock that runs while the page seeds can pass the target.
    await page.clock.install({ time: EVE });
    await page.clock.pauseAt(EVE + 1000);
    await seedBoard(page, doc({ id: D(0), title: "first", due: null }, tasks));
  }
  /** Runs the fake clock past local midnight (two minutes from 23:59). */
  const nextDay = (page) => page.clock.runFor(2 * 60 * 1000);

  test("the notice shows once a day, survives Dismiss and a reload, and a new day counts again", async ({
    page,
  }) => {
    await start(page, [
      mk(1, "a", { due: "2026-12-15" }),
      mk(2, "b", { due: "2026-12-15" }),
      mk(3, "c", { due: "2026-12-10" }),
      mk(4, "done", { due: "2026-12-15", status: "done", startedAt: STAMP, completedAt: STAMP }),
      mk(5, "gone", { due: "2026-12-15", deletedAt: STAMP }),
      mk(6, "tomorrow", { due: "2026-12-16" }),
    ]);
    const notice = page.getByRole("status").filter({ hasText: "due today" });
    await expect(notice).toHaveText(/2 tasks due today, 1 overdue/);
    await btn(page, "Dismiss").click();
    await expect(notice).toHaveCount(0);
    expect((await prefs(page)).remindedOn).toBe("2026-12-15");
    await page.reload();
    await expect(page.getByRole("status")).toHaveCount(0);
    await nextDay(page);
    await expect(notice).toHaveText(/1 task due today, 3 overdue/);
  });

  test("permission is requested only from the click", async ({ page }) => {
    await page.addInitScript(() => {
      window.asked = [];
      // Headless Chromium starts at "denied"; a first-time visitor sees "default".
      Object.defineProperty(Notification, "permission", { get: () => "default" });
      const orig = Notification.requestPermission.bind(Notification);
      Notification.requestPermission = (...a) => {
        window.asked.push({ active: navigator.userActivation.isActive });
        return orig(...a);
      };
    });
    await start(page, [mk(1, "a", { due: "2026-12-15" })]);
    await expect(page.getByRole("status")).toBeVisible();
    expect(await page.evaluate(() => window.asked)).toEqual([]);
    await btn(page, "Data").click();
    await btn(page, "Remind me").click();
    await expect.poll(() => page.evaluate(() => window.asked.length)).toBe(1);
    expect(await page.evaluate(() => window.asked)).toEqual([{ active: true }]);
  });

  // Wraps the real Notification. Headless Chromium keeps `Notification.permission` at "denied"
  // whatever the context grants, so the wrapper tracks what a normal browser would report:
  // "default" until the page asks, then the answer; `window.revoke()` is the user's later "Block".
  const SPY = (initial) => {
    window.made = [];
    let state = initial ?? "default";
    const Orig = window.Notification;
    class Spy extends Orig {
      constructor(t, o) {
        super(t, o);
        window.made.push({ t, tag: o?.tag });
      }
      static get permission() {
        return state;
      }
      static async requestPermission() {
        state = await Orig.requestPermission();
        return state;
      }
    }
    window.revoke = () => (state = "denied");
    Object.defineProperty(window, "Notification", {
      value: Spy,
      configurable: true,
      writable: true,
    });
  };

  test("granted: the same text is a system notification once, and Stop turns it off", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["notifications"], { origin: "http://localhost:14321" });
    await page.addInitScript(SPY);
    await start(page, [mk(1, "a", { due: "2026-12-16" }), mk(2, "b", { due: "2026-12-17" })]);
    await btn(page, "Data").click();
    await btn(page, "Remind me").click();
    await expect.poll(() => page.evaluate(() => window.made.length)).toBe(1);
    expect((await page.evaluate(() => window.made))[0].t).toBe("Desktop reminders are on.");
    await nextDay(page);
    await expect(page.getByRole("status")).toHaveText(/1 task due today/);
    expect((await page.evaluate(() => window.made)).slice(1)).toEqual([
      { t: "1 task due today", tag: "prune-due-2026-12-16" },
    ]);
    // Stop, then the next day: the notice comes, no system notification.
    await btn(page, "Data").click();
    await btn(page, "Stop desktop reminders").click();
    expect((await prefs(page)).remind).toBe(false);
    await page.clock.runFor(24 * 60 * 60 * 1000);
    await expect(page.getByRole("status")).toHaveText(/1 task due today/);
    expect(await page.evaluate(() => window.made.length)).toBe(2);
  });

  test("Stop desktop reminders in one tab stops a tab that opened with reminders on", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["notifications"], { origin: "http://localhost:14321" });
    await context.addInitScript(SPY, "granted");
    await start(page, [mk(1, "a", { due: "2026-12-16" })]);
    await btn(page, "Data").click();
    await btn(page, "Remind me").click();
    await expect.poll(() => page.evaluate(() => window.made.length)).toBe(1);
    // A second tab opens now: it loads the preference "on".
    const b = await context.newPage();
    await b.goto("/app/");
    await expect(b.getByRole("button", { name: "first" })).toBeVisible();
    // The first tab stops desktop reminders, then goes away so only the second tab ticks.
    await btn(page, "Data").click();
    await btn(page, "Stop desktop reminders").click();
    expect((await prefs(page)).remind).toBe(false);
    await page.close();
    await nextDay(b);
    await expect(b.getByRole("status")).toHaveText(/1 task due today/);
    expect(await b.evaluate(() => window.made.length)).toBe(0);
  });

  test("revoked later: no notification, no error, and the item reads Remind me again", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["notifications"], { origin: "http://localhost:14321" });
    await page.addInitScript(SPY);
    await start(page, [mk(1, "a", { due: "2026-12-16" })]);
    await btn(page, "Data").click();
    await btn(page, "Remind me").click();
    await expect.poll(() => page.evaluate(() => window.made.length)).toBe(1);
    await context.clearPermissions();
    await page.evaluate(() => {
      window.revoke();
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await nextDay(page);
    await expect(page.getByRole("status")).toHaveText(/1 task due today/);
    expect(await page.evaluate(() => window.made.length)).toBe(1);
    await btn(page, "Data").click();
    await expect(btn(page, "Remind me")).toBeVisible();
  });

  test("a constructor that throws (Android): the toast says so, remind stays off, the notice still shows", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      class Throws {
        static permission = "granted";
        static requestPermission() {
          return Promise.resolve("granted");
        }
        constructor() {
          throw new TypeError("Illegal constructor");
        }
      }
      Object.defineProperty(window, "Notification", {
        value: Throws,
        configurable: true,
        writable: true,
      });
    });
    await start(page, [mk(1, "a", { due: "2026-12-15" })]);
    await expect(page.getByRole("status")).toHaveText(/1 task due today/);
    await btn(page, "Data").click();
    await btn(page, "Remind me").click();
    await expect(
      page.getByText(
        "This browser can't show desktop reminders. prune still reminds you in the page.",
      ),
    ).toBeVisible();
    expect((await prefs(page)).remind).toBe(false);
  });
});

test.describe("the .ics export", () => {
  test.use({ locale: "en-GB", timezoneId: "Europe/Tallinn" });
  const E = (n) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`;
  const btn = (page, name) => page.getByRole("button", { name, exact: true });
  const HARD = "🎉 Pay rent, taxes; fees\nmore";

  async function start(page, tasks) {
    await page.clock.install({ time: Date.parse("2026-12-02T12:00:00+02:00") });
    await page.addInitScript(() => {
      window.blobTypes = [];
      const Orig = window.Blob;
      window.Blob = class extends Orig {
        constructor(parts, o) {
          super(parts, o);
          window.blobTypes.push(o?.type);
        }
      };
    });
    await seedBoard(page, { ...doc(), tasks });
  }

  test("Export due dates (.ics) downloads one VEVENT per dated open task", async ({ page }) => {
    await start(page, [
      task({ id: E(1), title: HARD, due: "2026-12-15" }),
      task({ id: E(2), title: "second", due: "2026-12-20" }),
      task({ id: E(3), title: "undated" }),
      task({
        id: E(4),
        title: "finished",
        due: "2026-12-10",
        status: "done",
        startedAt: STAMP,
        completedAt: STAMP,
      }),
    ]);
    await btn(page, "Data").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      btn(page, "Export due dates (.ics)").click(),
    ]);
    expect(download.suggestedFilename()).toBe("prune-due-2026-12-02.ics");
    const text = await readFile(await download.path(), "utf8");
    expect(text.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(text).toContain("DTSTART;VALUE=DATE:20261215\r\nDTEND;VALUE=DATE:20261216\r\n");
    // The newline, the comma and the semicolon are escaped; the emoji survives; lines fold at 75.
    expect(text.replaceAll("\r\n ", "")).toContain("SUMMARY:🎉 Pay rent\\, taxes\\; fees\\nmore");
    for (const l of text.split("\r\n"))
      expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(await page.evaluate(() => window.blobTypes)).toContain("text/calendar");
    // The JSON export reminder is untouched.
    await expect(page.getByText("Not exported yet")).toBeVisible();
  });

  test("the item is disabled when no dated open task exists", async ({ page }) => {
    await start(page, [task({ id: E(1), title: "undated" })]);
    await btn(page, "Data").click();
    await expect(btn(page, "Export due dates (.ics)")).toBeDisabled();
  });
});

test.describe("older data meets schema 3", () => {
  test.use({ locale: "en-GB", timezoneId: "Europe/Tallinn" });
  const V2_ID = "7a1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c22";
  const { due: _due, ...v2task } = task({ id: V2_ID, title: "from an old export" });

  async function importText(page, text) {
    await page.getByRole("button", { name: "Data", exact: true }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Import", exact: true }).click(),
    ]);
    await chooser.setFiles({
      name: "export.json",
      mimeType: "application/json",
      buffer: Buffer.from(text),
    });
  }

  test("a v2 export imports with no due date and the board then takes one", async ({ page }) => {
    await page.clock.install({ time: CLOCK });
    await page.goto("/app/");
    const file = {
      app: "prune",
      schemaVersion: 2,
      exportedAt: STAMP,
      projects: [],
      tasks: [v2task],
      purged: [],
    };
    await importText(page, JSON.stringify(file));
    const card = page.getByRole("button", { name: "from an old export" });
    await expect(card).toBeVisible();
    const t = await stored(page, V2_ID);
    expect(t.due).toBeNull();
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem("prune:board")).schemaVersion),
    ).toBe(SCHEMA_VERSION);
    await card.click();
    const panel = page.getByRole("dialog", { name: "Task" });
    await expect(panel.getByLabel("Due date", { exact: true })).toHaveValue("");
    await panel.getByLabel("Due date", { exact: true }).fill("2026-12-24");
    await page.keyboard.press("Escape");
    expect((await stored(page, V2_ID)).due).toBe("2026-12-24");
  });

  test("a file from a newer version shows the newer message and changes nothing", async ({
    page,
  }) => {
    await page.clock.install({ time: CLOCK });
    await seedBoard(page, doc());
    const before = await page.evaluate(() => localStorage.getItem("prune:board"));
    const file = {
      app: "prune",
      schemaVersion: SCHEMA_VERSION + 1,
      projects: [],
      tasks: [],
      purged: [],
    };
    await importText(page, JSON.stringify(file));
    await expect(page.getByText(MSG.newer)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("prune:board"))).toBe(before);
  });

  test("a stored v2 board upgrades on first load, keeping a v2 copy", async ({ page }) => {
    await page.clock.install({ time: CLOCK });
    const v2 = {
      ...doc(),
      schemaVersion: 2,
      tasks: [v2task, { ...v2task, id: ID, title: "second" }],
    };
    await page.goto("/app/");
    await page.evaluate((s) => localStorage.setItem("prune:board", s), JSON.stringify(v2));
    await page.reload();
    await expect(page.getByRole("button", { name: "from an old export" })).toBeVisible();
    const keys = await page.evaluate(() => Object.keys(localStorage));
    expect(keys).toContain("prune:board:backup:v2");
    expect(keys.filter((k) => k.includes(":damaged:"))).toEqual([]);
    const now = await page.evaluate(() => JSON.parse(localStorage.getItem("prune:board")));
    expect(now.schemaVersion).toBe(SCHEMA_VERSION);
    expect(now.tasks.map((t) => t.due)).toEqual([null, null]);
  });
});
