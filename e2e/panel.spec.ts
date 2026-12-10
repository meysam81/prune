import { expect, fillStorage, freeStorage, seedBoard, test } from "./fixtures";

const STAMP = "2026-12-01T09:00:00.000Z";
// Later than every seeded stamp, so the board never sees a timestamp in its future.
const CLOCK = Date.parse("2026-12-02T09:00:00.000Z");
const ID = "6f1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c11";
const DENTIST = "9d2e4c1a-3b5f-4e6d-8a7c-1f0b2e3d4c55";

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
    ...over,
  };
}

function doc({ projects = [], tasks = [], ...over } = {}) {
  return {
    schemaVersion: 1,
    projects: [
      { id: "inbox", name: "Inbox", createdAt: STAMP, updatedAt: STAMP, deletedAt: null },
      ...projects,
    ],
    tasks: [task(over), ...tasks],
  };
}

const column = (page, name) => page.getByRole("region", { name: new RegExp(`^${name}`) });
const stored = (page, id = ID) =>
  page.evaluate(
    (id) => JSON.parse(localStorage.getItem("prune:board")).tasks.find((t) => t.id === id),
    id,
  );

const FULL =
  "Storage is full, so your last change wasn't saved. Export your board, then empty the trash from the Data menu.";

/**
 * Reads the stored title as the dialog's close event starts, before the panel's own handler
 * (a capture listener on window runs first), so it shows what the close request itself saved.
 */
async function titleAtClose(page) {
  await page.evaluate(() =>
    window.addEventListener(
      "close",
      () => (window.atClose = JSON.parse(localStorage.getItem("prune:board")).tasks[0].title),
      { capture: true, once: true },
    ),
  );
  return () => page.evaluate(() => window.atClose);
}

/** True once the dialog's close event has run the panel's handler (registered after it). */
async function closeHandled(page) {
  await page.evaluate(() => {
    window.closeHandled = false;
    document
      .querySelector("dialog.panel")
      .addEventListener("close", () => (window.closeHandled = true), { once: true });
  });
  return () => page.evaluate(() => window.closeHandled);
}

/** Fake timers for the whole context, held still: a timer fires only on `runFor`. */
async function holdClock(page) {
  await page.clock.install({ time: CLOCK });
  await page.clock.pauseAt(CLOCK + 1000);
}

async function openPanel(page) {
  await page.getByRole("button", { name: "renew passport" }).click();
  const panel = page.getByRole("dialog", { name: "Task" });
  await expect(panel).toBeVisible();
  return panel;
}

test("the body saves 300 ms after the last keystroke and survives a reload", async ({ page }) => {
  await holdClock(page);
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  await expect(panel.getByLabel("Title")).toBeFocused();
  // --color-scrim, light: the UA backdrop would be rgba(0, 0, 0, 0.1).
  const scrim = await panel.evaluate((d) => getComputedStyle(d, "::backdrop").backgroundColor);
  expect(scrim).toBe("rgba(31, 42, 34, 0.32)");

  await panel.getByLabel("Notes").fill("Old one expires 14 Feb.");
  await page.clock.runFor(299);
  expect((await stored(page)).body).toBe("");
  await page.clock.runFor(1);
  expect((await stored(page)).body).toBe("Old one expires 14 Feb.");

  await page.reload();
  await expect((await openPanel(page)).getByLabel("Notes")).toHaveValue("Old one expires 14 Feb.");
});

test("typing survives a reload or a hidden page inside the 300 ms window", async ({ page }) => {
  await holdClock(page);
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  await panel.getByLabel("Notes").fill("Old one expires 14 Feb.");
  await page.reload();
  await expect((await openPanel(page)).getByLabel("Notes")).toHaveValue("Old one expires 14 Feb.");

  // A phone switching apps hides the page without unloading it.
  await panel.getByLabel("Notes").fill("Bring two photos.");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect((await stored(page)).body).toBe("Bring two photos.");

  // Chrome hides the page before a reload anyway; pagehide covers the browsers that don't.
  await panel.getByLabel("Notes").fill("Bring two photos and the old passport.");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  expect((await stored(page)).body).toBe("Bring two photos and the old passport.");
});

test.describe("in a British locale", () => {
  test.use({ locale: "en-GB", timezoneId: "Europe/Tallinn" });

  test("the dates match the artboard, with the year only when it isn't this one", async ({
    page,
  }) => {
    await holdClock(page);
    const done = "2026-12-02T08:00:00.000Z";
    await seedBoard(
      page,
      doc({
        status: "done",
        createdAt: "2025-12-04T09:00:00.000Z",
        startedAt: STAMP,
        completedAt: done,
        updatedAt: done,
      }),
    );
    const panel = await openPanel(page);
    await expect(panel.getByText("Added 4 Dec 2025 · Started 1 Dec · Done 2 Dec")).toBeVisible();
  });
});

test("a double click on a task opens the panel and leaves it open", async ({ page }) => {
  await seedBoard(page, doc());
  // The second click of the pair lands on the dimmed area: it is not a click outside.
  await page.getByRole("button", { name: "renew passport" }).dblclick();
  const panel = page.getByRole("dialog", { name: "Task" });
  await expect(panel).toBeVisible();
  await page.waitForTimeout(200);
  await expect(panel).toBeVisible();
});

test("a click outside closes the panel and saves what was typed", async ({ page }) => {
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  await panel.getByLabel("Title").fill("renew passport today");
  // 1280px wide: the panel is the right-hand sheet, so the top-left corner is the dimmed area.
  await page.mouse.click(10, 10);
  await expect(panel).toBeHidden();
  expect((await stored(page)).title).toBe("renew passport today");
});

test("a drag that starts inside the panel does not close it", async ({ page }) => {
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  const title = (await panel.getByLabel("Title").boundingBox())!;
  await page.mouse.move(title.x + 20, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, 300, { steps: 4 });
  await page.mouse.up();
  await expect(panel).toBeVisible();
});

test("a click on the panel's own padding does not close it", async ({ page }) => {
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  const box = (await panel.boundingBox())!;
  // Mid-height, clear of the rounded corners.
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await expect(panel).toBeVisible();
});

test("reduced motion stops the panel and backdrop fades", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  const names = await panel.evaluate((d) => [
    getComputedStyle(d).animationName,
    getComputedStyle(d, "::backdrop").animationName,
  ]);
  expect(names).toEqual(["none", "none"]);
});

test("switching tasks gives an unsaved draft one more try and never moves it", async ({ page }) => {
  await holdClock(page);
  await seedBoard(page, doc({ tasks: [task({ id: DENTIST, title: "book the dentist" })] }));
  const panel = await openPanel(page);
  const title = panel.getByLabel("Title");
  const dentist = page.getByRole("button", { name: "book the dentist" });

  // Storage has room again when the next task opens: the draft is saved then.
  await fillStorage(page);
  await title.fill("renew passport today");
  let closed = await closeHandled(page);
  await page.keyboard.press("Escape");
  await expect.poll(closed).toBe(true);
  await freeStorage(page);
  await dentist.click();
  await expect(title).toHaveValue("book the dentist");
  expect((await stored(page)).title).toBe("renew passport today");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // Still full when the next task opens: the draft is dropped, never carried over.
  await openPanel(page);
  await fillStorage(page);
  await title.fill("renew passport tomorrow");
  closed = await closeHandled(page);
  await page.keyboard.press("Escape");
  await expect.poll(closed).toBe(true);
  await dentist.click();
  await expect(title).toHaveValue("book the dentist");
  await freeStorage(page);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  expect((await stored(page, DENTIST)).title).toBe("book the dentist");
  expect((await stored(page)).title).toBe("renew passport today");
});

test("an empty title shows the error and closing restores the saved title", async ({ page }) => {
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  const title = panel.getByLabel("Title");
  await title.fill("");
  await expect(panel.getByText("Enter a title (up to 200 characters).")).toBeVisible();
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toHaveAccessibleDescription("Enter a title (up to 200 characters).");

  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toBeHidden();
  const card = column(page, "Todo").getByRole("button", { name: "renew passport" });
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  await expect((await openPanel(page)).getByLabel("Title")).toHaveValue("renew passport");
  await expect(panel.getByText("Enter a title (up to 200 characters).")).toHaveCount(0);
  expect((await stored(page)).title).toBe("renew passport");
});

test("typing goes on after a pause and closing saves the rest at once", async ({ page }) => {
  await holdClock(page);
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  const title = panel.getByLabel("Title");
  await title.fill("renew passport ");
  await page.clock.runFor(300);
  expect((await stored(page)).title).toBe("renew passport");
  // The saved title is trimmed; the field keeps the space the user typed.
  await title.pressSequentially("and visa");
  await expect(title).toHaveValue("renew passport and visa");
  const atClose = await titleAtClose(page);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  // The clock is held, so only the close can have saved it, and the key press already had.
  await expect.poll(atClose).toBe("renew passport and visa");
  await expect(
    column(page, "Todo").getByRole("button", { name: "renew passport and visa" }),
  ).toBeVisible();

  // A back gesture closes with no key press: the close event saves, a frame later.
  await (await openPanel(page)).getByLabel("Notes").fill("Bring two photos.");
  await panel.evaluate((d) => d.requestClose());
  await expect(panel).toBeHidden();
  await expect.poll(async () => (await stored(page)).body).toBe("Bring two photos.");
});

test("a save that fails keeps the typing in the field until it can be saved", async ({ page }) => {
  await holdClock(page);
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  await fillStorage(page);
  await panel.getByLabel("Title").fill("renew passport today");
  await page.clock.runFor(300);
  // The page's banner sits behind the modal, so the panel says it too.
  await expect(panel.getByRole("alert")).toHaveText(FULL);
  await panel.getByLabel("Priority").selectOption({ label: "P1" });
  await expect(panel.getByLabel("Priority")).toHaveValue("");
  await expect(panel.getByLabel("Title")).toHaveValue("renew passport today");
  expect(await stored(page)).toMatchObject({ title: "renew passport", priority: null });

  // Closing doesn't trap the user; the card keeps the saved title, the typing waits for a reopen.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(
    column(page, "Todo").getByRole("button", { name: "renew passport", exact: true }),
  ).toBeVisible();
  await expect((await openPanel(page)).getByLabel("Title")).toHaveValue("renew passport today");

  await freeStorage(page);
  const atClose = await titleAtClose(page);
  await panel.getByRole("button", { name: "Close" }).click();
  await expect.poll(atClose).toBe("renew passport today");
});

test("the selects save on change and Delete closes the panel with a toast", async ({ page }) => {
  const errands = {
    id: "0b0e2f5c-8a4e-4c1d-b0a2-6c3e9d7f1a22",
    name: "Errands",
    createdAt: STAMP,
    updatedAt: STAMP,
    deletedAt: null,
  };
  await seedBoard(page, doc({ projects: [errands] }));
  await page.getByRole("button", { name: "Task actions" }).click();
  await page.getByRole("button", { name: "Open" }).click();
  let panel = page.getByRole("dialog", { name: "Task" });
  await expect(panel.getByLabel("Title")).toBeFocused();
  await panel.getByLabel("Priority").selectOption({ label: "P1" });
  await panel.getByLabel("Status").selectOption({ label: "Doing" });
  await panel.getByLabel("Project").selectOption({ label: "Errands" });
  await panel.getByRole("button", { name: "Close" }).click();
  const card = column(page, "Doing").getByRole("article");
  // The menu's Open item is gone, so focus returns to the card's title.
  await expect(card.getByRole("button", { name: "renew passport" })).toBeFocused();
  await expect(card.getByText("P1", { exact: true })).toBeVisible();
  await expect(card.getByText("Errands")).toBeVisible();

  panel = await openPanel(page);
  await expect(panel.getByText(/^Added .+ · Started [^—]+ · Done —$/)).toBeVisible();
  await panel.getByRole("button", { name: "Delete task" }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByText("Task deleted.")).toBeVisible();
  await expect(page.getByRole("button", { name: "renew passport" })).toHaveCount(0);
});

test("Delete in the panel focuses Undo, and quick-add gets focus when the toast runs out", async ({
  page,
}) => {
  await holdClock(page);
  await seedBoard(page, doc());
  const panel = await openPanel(page);
  await panel.getByRole("button", { name: "Delete task" }).press("Enter");
  await expect(panel).toBeHidden();
  const undo = page.locator("[aria-live=polite]").getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await page.clock.runFor(5000);
  await expect(undo).toHaveCount(0);
  await expect(page.getByLabel("New task")).toBeFocused();
});

test("a draft survives another tab's change to the same task and both persist", async ({
  context,
}) => {
  const a = await context.newPage();
  const b = await context.newPage();
  // page.clock is the context's clock: B is held too, and B's flow needs no timer.
  await holdClock(a);
  await seedBoard(a, doc());
  await b.goto("/app/");

  const panelA = await openPanel(a);
  await panelA.getByLabel("Notes").fill("Photos from the shop on Elm Street.");

  const panelB = await openPanel(b);
  await panelB.getByLabel("Priority").selectOption({ label: "P2" });
  await expect(panelA.getByLabel("Priority")).toHaveValue("2");
  await expect(panelA.getByLabel("Notes")).toHaveValue("Photos from the shop on Elm Street.");
  expect(await stored(a)).toMatchObject({ priority: 2, body: "" });

  await a.clock.runFor(400);
  expect(await stored(a)).toMatchObject({
    priority: 2,
    body: "Photos from the shop on Elm Street.",
  });
  for (const p of [a, b]) {
    await p.reload();
    await expect(column(p, "Todo").getByText("P2", { exact: true })).toBeVisible();
    await expect((await openPanel(p)).getByLabel("Notes")).toHaveValue(
      "Photos from the shop on Elm Street.",
    );
  }
});

test("a task deleted in another tab disables the panel until it comes back", async ({
  context,
}) => {
  const a = await context.newPage();
  const b = await context.newPage();
  await seedBoard(a, doc());
  await b.goto("/app/");
  const panelA = await openPanel(a);

  await b.getByRole("button", { name: "Task actions" }).click();
  await b.getByRole("button", { name: "Delete" }).click();
  await expect(panelA.getByText("This task was deleted in another tab.")).toBeVisible();
  await expect(panelA.getByLabel("Title")).toBeDisabled();
  await expect(panelA.getByLabel("Notes")).toBeDisabled();
  await expect(panelA.getByRole("button", { name: "Delete task" })).toBeDisabled();

  await b.getByRole("button", { name: "Undo" }).click();
  await expect(panelA.getByText("This task was deleted in another tab.")).toHaveCount(0);
  await expect(panelA.getByLabel("Title")).toBeEnabled();
});
