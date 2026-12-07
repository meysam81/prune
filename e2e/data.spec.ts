import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures";
import { MSG } from "../src/board/lib/messages";

const btn = (page, name) => page.getByRole("button", { name, exact: true });
const openData = (page) => btn(page, "Data").click();

async function addTask(page, title) {
  await page.getByLabel("New task").fill(title);
  await page.getByLabel("New task").press("Enter");
  await expect(page.getByRole("button", { name: title })).toBeVisible();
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

  await openData(page);
  await page.locator("input[type=file]").setInputFiles(path);
  await expect(page.getByText("Imported: 2 added, 0 updated.")).toBeVisible();
  await expect(page.getByRole("button", { name: "first task" })).toBeVisible();
  await expect(page.getByRole("button", { name: "second task" })).toBeVisible();

  await btn(page, "Undo").click();
  await expect(page.getByRole("button", { name: "first task" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "second task" })).toHaveCount(0);
});

test("a file that is not an export shows an error toast, and the same file can be picked again", async ({
  page,
}) => {
  await page.goto("/app/");
  const bad = { name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{nope") };
  for (let i = 0; i < 2; i++) {
    await openData(page);
    await page.locator("input[type=file]").setInputFiles(bad);
    await expect(page.getByText(MSG.importInvalid)).toBeVisible();
    await page.getByText(MSG.importInvalid).waitFor({ state: "hidden" });
  }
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
  const seeded = JSON.stringify({ schemaVersion: 2, projects: [], tasks: [], marker: "v2" });
  await page.goto("/app/");
  await page.evaluate((s) => localStorage.setItem("prune:board", s), seeded);
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: MSG.newer })).toBeVisible();
  await expect(page.getByLabel("New task")).toBeDisabled();

  await openData(page);
  await expect(btn(page, "Import")).toBeDisabled();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    btn(page, "Export").click(),
  ]);
  expect(await readFile(await download.path(), "utf8")).toBe(seeded);
});

test("the newer-version banner offers a download of the stored data", async ({ page }) => {
  const seeded = JSON.stringify({ schemaVersion: 2, projects: [], tasks: [], marker: "v2" });
  await page.goto("/app/");
  await page.evaluate((s) => localStorage.setItem("prune:board", s), seeded);
  await page.reload();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    btn(page, "Download your data").click(),
  ]);
  expect(await readFile(await download.path(), "utf8")).toBe(seeded);
});

test("removing deleted tasks permanently asks first and drops them from the export", async ({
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

  await openData(page);
  let message = "";
  page.once("dialog", (d) => {
    message = d.message();
    void d.accept();
  });
  await btn(page, "Remove deleted tasks permanently…").click();
  expect(message).toBe(MSG.confirmPurge(1, 0));

  const after = await readFile(await (await exportFile(page)).path(), "utf8");
  expect(after).not.toContain("doomed task");
  expect(after).toContain("kept task");
});

test("purge is disabled while nothing is deleted", async ({ page }) => {
  await page.goto("/app/");
  await openData(page);
  await expect(btn(page, "Remove deleted tasks permanently…")).toBeDisabled();
});

test("the export reminder shows until the first export", async ({ page }) => {
  await page.goto("/app/");
  await expect(page.getByText(MSG.exportReminder(null))).toHaveCount(0);
  await addTask(page, "remember me");
  await expect(page.getByText(MSG.exportReminder(null))).toBeVisible();
  await exportFile(page);
  await expect(page.getByText(MSG.exportReminder(null))).toHaveCount(0);
});

test("the menu footer carries the Safari storage note", async ({ page }) => {
  await page.goto("/app/");
  await openData(page);
  await expect(page.getByText(MSG.safariHelp)).toBeVisible();
});
