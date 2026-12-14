/**
 * Directory and share images from the real app: `bun run store` builds the site and
 * writes 1280x800 screenshots, the 512px logo and the 1200x630 share image to store/
 * (git-ignored). The share image is public/og.png, which the site serves, copied.
 * The boards hold made-up tasks, never anyone's data.
 */
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, seedBoard, test } from "./fixtures";

const ROOT = path.join(import.meta.dirname, "..");
const OUT = path.resolve(process.env.STORE_DIR ?? path.join(ROOT, "store"));
const STAMP = "2026-12-07T09:00:00.000Z";
// "Today" for the screenshots, so the due dates read the same on every run.
const TODAY = new Date("2026-12-14T09:30:00");

test.skip(process.env.STORE !== "1", "STORE=1 only");
test.use({ viewport: { width: 1280, height: 800 } });

const project = (id: string, name: string) => ({
  id,
  name,
  createdAt: STAMP,
  updatedAt: STAMP,
  deletedAt: null,
});

let n = 0;
function task(
  title: string,
  projectId: string,
  status: string,
  priority: number | null,
  due: string | null,
  body = "",
) {
  n += 1;
  const done = status === "done" ? "2026-12-12T16:00:00.000Z" : null;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    projectId,
    title,
    body,
    priority,
    status,
    createdAt: STAMP,
    updatedAt: done ?? STAMP,
    startedAt: status === "todo" ? null : "2026-12-10T10:00:00.000Z",
    completedAt: done,
    deletedAt: null,
    due,
  };
}

const LAUNCH = "1b1f0a52-6a77-4c0e-9d3c-5d1e2f3a4b01";
const STUDIO = "1b1f0a52-6a77-4c0e-9d3c-5d1e2f3a4b02";
const HOME = "1b1f0a52-6a77-4c0e-9d3c-5d1e2f3a4b03";
const CHANGELOG = "Draft the changelog for 2.3";
const DOC = {
  schemaVersion: 3,
  purged: [],
  projects: [
    project("inbox", "Inbox"),
    project(LAUNCH, "Launch"),
    project(STUDIO, "Studio"),
    project(HOME, "Home"),
  ],
  tasks: [
    task("Send the invoice to Example Studio", STUDIO, "todo", 1, "2026-12-12"),
    task("Book the dentist", HOME, "todo", 2, "2026-12-14"),
    task(
      CHANGELOG,
      LAUNCH,
      "todo",
      1,
      "2026-12-16",
      "Group it by what a user sees.\nLink the three fixed bugs.\nAsk Sam at example.org to read it before Friday.",
    ),
    task("Fix the signup form on mobile", LAUNCH, "doing", 0, "2026-12-15"),
    task("Write the newsletter intro", STUDIO, "doing", 2, "2026-12-18"),
    task("Sort the garage shelves", HOME, "doing", 4, null),
    task("Order printer toner", HOME, "done", 3, null),
    task("Publish the 2.2 release notes", LAUNCH, "done", 1, "2026-12-11"),
    task("Back up the photo library", HOME, "done", 4, null),
  ],
};

async function open(page: import("@playwright/test").Page) {
  await page.clock.setFixedTime(TODAY);
  await seedBoard(page, DOC);
  await expect(page.getByRole("button", { name: CHANGELOG })).toBeVisible();
  await page.mouse.move(0, 0);
}

test.describe("light", () => {
  test.use({ colorScheme: "light" });

  test("store images", async ({ page }) => {
    await mkdir(OUT, { recursive: true });
    await copyFile(path.join(ROOT, "public/og.png"), path.join(OUT, "og.png"));
    // The sprout mark in its light colours, square and transparent, drawn by the browser.
    const logo = await page.context().newPage();
    await logo.setViewportSize({ width: 512, height: 512 });
    await logo.setContent(
      `<!doctype html><body style="margin:0;background:transparent"><img width="512" height="512" src="data:image/svg+xml;base64,${(await readFile(path.join(ROOT, "public/favicon.svg"))).toString("base64")}">`,
    );
    await logo.screenshot({ path: path.join(OUT, "logo-512.png"), omitBackground: true });
    await logo.close();

    await open(page);
    await page.screenshot({ path: path.join(OUT, "01-board.png") });

    await page.getByRole("button", { name: CHANGELOG }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(600); // the panel slides in
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(OUT, "02-task.png") });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    // One project: the picker narrows the board to it.
    await page
      .getByRole("banner")
      .getByLabel("Project", { exact: true })
      .selectOption({ label: "Launch" });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(OUT, "03-project.png") });
  });
});

test.describe("dark", () => {
  test.use({ colorScheme: "dark" });

  test("dark board", async ({ page }) => {
    await open(page);
    await page.screenshot({ path: path.join(OUT, "04-dark.png") });
  });
});
