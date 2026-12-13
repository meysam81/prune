import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { MSG } from "../src/board/lib/messages";

/**
 * A deploy under an open tab. The board asks the host for its own page when the tab wakes, at
 * most once every five minutes, and offers the new build in a toast that stays. The host is
 * played by request interception: only the app's own read of the page (a fetch) is answered
 * here, page loads pass through to the real build.
 */

const BOARD = /\/_astro\/BoardApp\.[\w-]+\.js/;
const INTERVAL = "05:01";

interface Host {
  /** The app's reads of its own page that reached the host. */
  fetches: number;
  /** What the host answers with, given the page as it is really served. */
  respond: (shell: string) => string;
}

async function stubHost(page: Page): Promise<Host> {
  const shell = await (await page.request.get("/app/")).text();
  expect(shell, "the target serves a built board").toMatch(BOARD);
  const host: Host = { fetches: 0, respond: (s) => s };
  await page.route(
    (url) => url.pathname === "/app/",
    (route) => {
      if (route.request().resourceType() !== "fetch") return route.fallback();
      host.fetches++;
      return route.fulfill({ contentType: "text/html", body: host.respond(shell) });
    },
  );
  return host;
}

const deploy = (n: number) => (shell: string) =>
  shell.replace(BOARD, `/_astro/BoardApp.deploy${n}.js`);

async function openBoard(page: Page): Promise<Host> {
  await page.clock.install();
  const host = await stubHost(page);
  await page.goto("/app/");
  await expect(page.getByLabel("New task")).toBeVisible();
  return host;
}

const wake = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
const toast = (page: Page) =>
  page.locator("[aria-live=polite] .toast").filter({ hasText: MSG.updateReady });
/** Long enough for an answer to be read and rendered; the page's own clock is not used. */
const settle = (page: Page) => page.waitForTimeout(300);

const markTab = (page: Page) =>
  page.evaluate(() => void ((window as unknown as { __tab?: number }).__tab = 1));
const tabMark = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tab?: number }).__tab);

test("a deploy under an open tab offers the new build once, and Reload loads the page again", async ({
  page,
}) => {
  const host = await openBoard(page);
  host.respond = deploy(1);

  // Inside the interval the host is not asked at all.
  await wake(page);
  await settle(page);
  expect(host.fetches).toBe(0);
  await expect(toast(page)).toHaveCount(0);

  // The three wake events arrive together: one read.
  await page.clock.fastForward(INTERVAL);
  await wake(page);
  await wake(page);
  await expect(toast(page)).toHaveCount(1);
  await expect(toast(page).getByRole("button", { name: "Reload" })).toBeVisible();
  expect(host.fetches).toBe(1);

  // A second deploy and more wakes: the offer stands, nothing more is read.
  host.respond = deploy(2);
  await page.clock.fastForward(INTERVAL);
  await wake(page);
  await settle(page);
  expect(host.fetches).toBe(1);
  await expect(toast(page)).toHaveCount(1);

  await markTab(page);
  await Promise.all([
    page.waitForEvent("load"),
    toast(page).getByRole("button", { name: "Reload" }).click(),
  ]);
  expect(await tabMark(page), "a full page load").toBeUndefined();
  await expect(page.getByLabel("New task")).toBeVisible();
  await expect(toast(page)).toHaveCount(0);
});

test("the same build and a page that is not the board offer nothing; the next deploy does", async ({
  page,
}) => {
  const host = await openBoard(page);

  await page.clock.fastForward(INTERVAL);
  await wake(page);
  await expect.poll(() => host.fetches).toBe(1);
  await settle(page);
  await expect(toast(page)).toHaveCount(0);

  // A captive portal answers for the site.
  host.respond = () => "<!doctype html><html><body>Sign in to Wi-Fi</body></html>";
  await page.clock.fastForward(INTERVAL);
  await wake(page);
  await expect.poll(() => host.fetches).toBe(2);
  await settle(page);
  await expect(toast(page)).toHaveCount(0);

  // The same tab is still listening.
  host.respond = deploy(1);
  await page.clock.fastForward(INTERVAL);
  await wake(page);
  await expect(toast(page)).toHaveCount(1);
  expect(host.fetches).toBe(3);
});

test("with the offer up, a keyboard delete still focuses Undo and hands focus on when it runs out", async ({
  page,
}) => {
  const host = await openBoard(page);
  host.respond = deploy(1);
  await page.getByLabel("New task").fill("renew passport");
  await page.getByLabel("New task").press("Enter");
  await page.clock.fastForward(INTERVAL);
  await wake(page);
  await expect(toast(page)).toHaveCount(1);

  await page.getByRole("button", { name: "renew passport" }).click();
  const panel = page.getByRole("dialog", { name: "Task" });
  await panel.getByRole("button", { name: "Delete task" }).press("Enter");
  await expect(panel).toBeHidden();
  const undo = page.locator("[aria-live=polite]").getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await page.clock.runFor(5000);
  await expect(undo).toHaveCount(0);
  await expect(page.getByLabel("New task")).toBeFocused();
  await expect(toast(page)).toHaveCount(1);
});
