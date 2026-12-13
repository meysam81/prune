import { readFile } from "node:fs/promises";
import { expect, fillStorage, freeStorage, seedBoard, test } from "./fixtures";
import { MSG } from "../src/board/lib/messages";
import { SCHEMA_VERSION } from "../src/board/lib/model";
import { newerDocText } from "../src/board/lib/test-fixtures";

const btn = (page, name) => page.getByRole("button", { name, exact: true });
const openData = (page) => btn(page, "Data").click();
const ask = (page) => page.getByRole("alertdialog", { name: "Empty the trash?" });
/** prune asks in its own dialog: the browser's must never open. */
const noBrowserDialog = (page) =>
  page.on("dialog", (d) => {
    throw new Error(`browser dialog: ${d.message()}`);
  });

async function addTask(page, title) {
  await page.getByLabel("New task").fill(title);
  await page.getByLabel("New task").press("Enter");
  await expect(page.getByRole("button", { name: title })).toBeVisible();
}

const board = (page) => page.evaluate(() => localStorage.getItem("prune:board"));
const fileInput = (page) => page.locator("input[type=file]");

/** Opens the Data menu and picks `files` through the Import item and the browser's file chooser. */
async function importFiles(page, files) {
  await openData(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    btn(page, "Import").click(),
  ]);
  await chooser.setFiles(files);
}

async function exportFile(page) {
  await openData(page);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    btn(page, "Export").click(),
  ]);
  return download;
}

test("export, wipe, import brings both tasks back, and Undo takes them out again", async ({
  page,
}) => {
  await page.goto("/app/");
  await addTask(page, "first task");
  await addTask(page, "second task");
  const download = await exportFile(page);
  expect(download.suggestedFilename()).toMatch(/^prune-\d{4}-\d{2}-\d{2}\.json$/);
  const path = await download.path();

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole("button", { name: "first task" })).toHaveCount(0);

  await importFiles(page, path);
  await expect(fileInput(page)).toHaveValue("");
  await expect(page.getByText("Imported: 2 added, 0 updated.")).toBeVisible();
  await expect(page.getByRole("button", { name: "first task" })).toBeVisible();
  await expect(page.getByRole("button", { name: "second task" })).toBeVisible();

  await btn(page, "Undo").click();
  await expect(page.getByRole("button", { name: "first task" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "second task" })).toHaveCount(0);
});

test("a file that is not an export shows an error toast, leaves the board alone, and can be picked again", async ({
  page,
}) => {
  await page.goto("/app/");
  await addTask(page, "survivor");
  const before = await board(page);
  const bad = { name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{nope") };
  for (let i = 0; i < 2; i++) {
    await importFiles(page, bad);
    await expect(page.getByText(MSG.importInvalid)).toBeVisible();
    await expect(fileInput(page)).toHaveValue("");
    await page.getByText(MSG.importInvalid).waitFor({ state: "hidden" });
  }
  expect(await board(page)).toBe(before);
});

test("a damaged board is kept aside and deleted only after it was downloaded", async ({ page }) => {
  await page.goto("/app/");
  await page.evaluate(() => localStorage.setItem("prune:board", "{oops"));
  await page.reload();
  const alert = page.getByRole("alert").filter({ hasText: MSG.damaged });
  await expect(alert).toBeVisible();
  const key = await page.evaluate(
    () => Object.keys(localStorage).find((k) => k.startsWith("prune:board:damaged:")) ?? null,
  );
  expect(key).not.toBeNull();
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe("{oops");

  const del = alert.getByRole("button", { name: "Delete damaged copy" });
  await expect(del).toBeDisabled();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    alert.getByRole("button", { name: "Download damaged data" }).click(),
  ]);
  expect(await readFile(await download.path(), "utf8")).toBe("{oops");
  await expect(del).toBeEnabled();
  await del.click();
  await expect(alert).toHaveCount(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();
});

test("a board from a newer version is read-only, and Export hands back the stored text", async ({
  page,
}) => {
  const seeded = newerDocText();
  await page.goto("/app/");
  await page.evaluate((s) => localStorage.setItem("prune:board", s), seeded);
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: MSG.newer })).toBeVisible();
  await expect(page.getByLabel("New task")).toBeDisabled();

  await openData(page);
  await expect(btn(page, "Import")).toBeDisabled();
  await expect(btn(page, MSG.emptyTrash)).toBeDisabled();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    btn(page, "Export").click(),
  ]);
  // Not named like an export: Import refuses the stored text.
  expect(download.suggestedFilename()).toMatch(/^prune-stored-\d{4}-\d{2}-\d{2}\.json$/);
  expect(await readFile(await download.path(), "utf8")).toBe(seeded);
  expect(await board(page)).toBe(seeded);
});

test("the newer-version banner offers a download of the stored data", async ({ page }) => {
  const seeded = newerDocText();
  await page.goto("/app/");
  await page.evaluate((s) => localStorage.setItem("prune:board", s), seeded);
  await page.reload();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    btn(page, "Download your data").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^prune-stored-\d{4}-\d{2}-\d{2}\.json$/);
  expect(await readFile(await download.path(), "utf8")).toBe(seeded);
  expect(await board(page)).toBe(seeded);
});

test("the newer-version banner offers Reload, which loads the page again", async ({ page }) => {
  await page.goto("/app/");
  await page.evaluate((s) => localStorage.setItem("prune:board", s), newerDocText());
  await page.reload();
  const banner = page.getByRole("alert").filter({ hasText: MSG.newer });
  await expect(banner.getByRole("button", { name: "Download your data" })).toBeVisible();
  await page.evaluate(() => void (window.__tab = 1));
  await Promise.all([
    page.waitForEvent("load"),
    banner.getByRole("button", { name: "Reload", exact: true }).click(),
  ]);
  expect(await page.evaluate(() => window.__tab), "a full page load").toBeUndefined();
  // This build is still the older one: the notice is back, with its button.
  await expect(banner.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
});

test("a banner that a reload cannot help has no Reload button", async ({ page }) => {
  // A browser that refuses to store: the board is read-only from the start, like the
  // newer-version one, but loading the page again changes nothing.
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Denied.", "SecurityError");
    };
  });
  await page.goto("/app/");
  await expect(page.getByRole("alert").filter({ hasText: MSG.blocked })).toBeVisible();
  await expect(page.getByLabel("New task")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Reload", exact: true })).toHaveCount(0);
});

test("emptying the trash asks first, in prune's own dialog, and drops the tasks from the export", async ({
  page,
}) => {
  await page.goto("/app/");
  await addTask(page, "doomed task");
  await addTask(page, "kept task");
  await page.getByRole("button", { name: "Task actions" }).first().click();
  await btn(page, "Delete").click();
  await expect(page.getByText(MSG.taskDeleted)).toBeVisible();
  await page.getByText(MSG.taskDeleted).waitFor({ state: "hidden" });

  const before = await readFile(await (await exportFile(page)).path(), "utf8");
  expect(before).toContain("doomed task");

  noBrowserDialog(page);
  await openData(page);
  await btn(page, MSG.emptyTrash).click();
  await expect(ask(page)).toBeVisible();
  await expect(ask(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(ask(page)).toContainText("permanently removes 1 deleted task.");
  await expect(ask(page)).not.toContainText("another device");
  await ask(page).getByRole("button", { name: "Delete permanently" }).click();
  await expect(ask(page)).toBeHidden();

  const after = await readFile(await (await exportFile(page)).path(), "utf8");
  expect(after).not.toContain("doomed task");
  expect(after).toContain("kept task");
});

test("Cancel keeps the deleted task and returns focus to Data", async ({ page }) => {
  await page.goto("/app/");
  await addTask(page, "still here");
  await page.getByRole("button", { name: "Task actions" }).first().click();
  await btn(page, "Delete").click();
  await page.getByText(MSG.taskDeleted).waitFor({ state: "hidden" });
  noBrowserDialog(page);
  await openData(page);
  await btn(page, MSG.emptyTrash).click();
  await ask(page).getByRole("button", { name: "Cancel" }).click();
  await expect(ask(page)).toBeHidden();
  await expect(btn(page, "Data")).toBeFocused();
  const out = await readFile(await (await exportFile(page)).path(), "utf8");
  expect(out).toContain("still here");
});

test("a full storage shows the alert, and the next saved change clears it", async ({ page }) => {
  await page.goto("/app/");
  await fillStorage(page);
  await page.getByLabel("New task").fill("too big");
  await page.getByLabel("New task").press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: MSG.storageFull })).toBeVisible();
  await freeStorage(page);
  await addTask(page, "fits now");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("purge is disabled while nothing is deleted", async ({ page }) => {
  await page.goto("/app/");
  await openData(page);
  await expect(btn(page, MSG.emptyTrash)).toBeDisabled();
});

test("the export reminder shows until the first export", async ({ page }) => {
  await page.goto("/app/");
  await expect(page.getByText(MSG.exportReminder(null))).toHaveCount(0);
  await addTask(page, "remember me");
  await expect(page.getByText(MSG.exportReminder(null))).toBeVisible();
  await exportFile(page);
  await expect(page.getByText(MSG.exportReminder(null))).toHaveCount(0);
});

test("the menu holds four short items and no note", async ({ page }) => {
  await page.goto("/app/");
  await openData(page);
  await expect(page.locator("[data-menu-item]")).toHaveText([
    "Export",
    "Import",
    MSG.emptyTrash,
    MSG.due.remindMe,
  ]);
  await expect(page.getByText("Safari")).toHaveCount(0);
});

test("the trash item shows how many records it would remove", async ({ page }) => {
  await page.goto("/app/");
  await addTask(page, "doomed task");
  await page.getByRole("button", { name: "Task actions" }).first().click();
  await btn(page, "Delete").click();
  await openData(page);
  // The count is for the eye: the button's name stays "Empty trash…".
  await expect(btn(page, MSG.emptyTrash)).toContainText("1");
});

test("an M1 board loads after the upgrade", async ({ page }) => {
  const stamp = "2026-12-01T09:00:00.000Z";
  const task = (id, title) => ({
    id,
    projectId: "inbox",
    title,
    body: "",
    priority: null,
    status: "todo",
    createdAt: stamp,
    updatedAt: stamp,
    startedAt: null,
    completedAt: null,
    deletedAt: null,
  });
  await seedBoard(page, {
    schemaVersion: 1,
    projects: [{ id: "inbox", name: "Inbox", createdAt: stamp, updatedAt: stamp, deletedAt: null }],
    tasks: [
      task("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Old one"),
      task("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Old two"),
    ],
  });
  await expect(page.getByRole("button", { name: "Old one" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Old two" })).toBeVisible();
  expect(JSON.parse((await board(page)) ?? "null").schemaVersion).toBe(SCHEMA_VERSION);
});

test("the second click of a double click cannot answer the confirmation", async ({ page }) => {
  await page.goto("/app/");
  await addTask(page, "still here");
  await page.getByRole("button", { name: "Task actions" }).first().click();
  await btn(page, "Delete").click();
  await page.getByText(MSG.taskDeleted).waitFor({ state: "hidden" });
  await openData(page);
  // Time stands still, so the second click arrives in the instant the dialog opened.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await btn(page, MSG.emptyTrash).click();
  const action = ask(page).getByRole("button", { name: "Delete permanently" });
  // What the browser sends for the second click of a pair: a click with a count of two.
  await action.dispatchEvent("click", { detail: 2 });
  await expect(ask(page)).toBeVisible();
  // A single click is a decision, however soon.
  await action.click();
  await expect(ask(page)).toBeHidden();
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("a tap that lands on the confirmation as it opens does not answer it", async ({ page }) => {
    await page.goto("/app/");
    await addTask(page, "still here");
    await page.getByRole("button", { name: "Task actions" }).first().click();
    await btn(page, "Delete").click();
    await page.getByText(MSG.taskDeleted).waitFor({ state: "hidden" });
    await openData(page);
    // Time stands still: the second tap arrives in the same instant the dialog opened.
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000);
    await btn(page, MSG.emptyTrash).tap();
    const action = ask(page).getByRole("button", { name: "Delete permanently" });
    await action.tap();
    await expect(ask(page)).toBeVisible();
    // A moment later the same tap is a decision.
    await page.clock.runFor(600);
    await action.tap();
    await expect(ask(page)).toBeHidden();
  });
});
