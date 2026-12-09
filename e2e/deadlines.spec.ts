import { expect, test } from "./fixtures";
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
