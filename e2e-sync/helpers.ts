import { expect, type Page } from "@playwright/test";
import { API } from "./ports";

export const dialog = (page: Page) => page.getByRole("dialog", { name: "Sync" });
export const pill = (page: Page) => page.getByTestId("sync-status");
export const message = (page: Page) => page.getByTestId("sync-message");

export async function openApp(page: Page): Promise<void> {
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeVisible();
}

export async function openSync(page: Page): Promise<void> {
  if (await dialog(page).isVisible()) return;
  await page.getByRole("button", { name: "Sync", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
}

export async function closeSync(page: Page): Promise<void> {
  if (!(await dialog(page).isVisible())) return;
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  // The dialog's own close handler hands focus back to its opener a moment after the dialog is
  // hidden. Let it run, or a fast test types into a field and has the focus taken from it.
  await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeFocused();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
}

/** The code of the kit on screen (the dialog shows it in four groups). */
export async function readKit(page: Page): Promise<string> {
  await expect(page.getByTestId("kit-code")).toBeVisible();
  return (await page.getByTestId("kit-code").textContent())!.trim();
}

export const thirdGroup = (code: string): string => code.split("-")[2]!;

/** Opens the dialog, asks for a kit and returns it; nothing is sent yet. */
export async function showKit(page: Page): Promise<string> {
  await openSync(page);
  await page.getByRole("button", { name: "Turn on sync" }).click();
  return readKit(page);
}

export async function confirmKit(page: Page, code: string): Promise<void> {
  await page.getByLabel(/Third group/).fill(thirdGroup(code));
  await page.getByRole("button", { name: "Continue" }).click();
}

/** Turns sync on from the dialog; returns the kit. The dialog stays open on "Sync is on.". */
export async function turnOn(page: Page): Promise<string> {
  const code = await showKit(page);
  await confirmKit(page, code);
  await expect(message(page)).toHaveText("Sync is on.");
  await waitSynced(page);
  return code;
}

export async function waitSynced(page: Page, timeout?: number): Promise<void> {
  await expect(pill(page)).toContainText("Synced", { timeout });
}

/** Presses "Sync now" and waits for the answer to the call it makes, then closes the dialog. */
export async function syncNow(page: Page): Promise<void> {
  await openSync(page);
  const answered = page.waitForResponse(
    (r) => r.url().startsWith(`${API}/api/v1/board`) && r.request().method() !== "OPTIONS",
  );
  await page.getByRole("button", { name: "Sync now" }).click();
  await answered;
  await waitSynced(page);
  await closeSync(page);
}

/** Joins with a kit from the "Already syncing?" view of an open dialog. */
export async function joinWith(page: Page, code: string): Promise<void> {
  await openSync(page);
  await page.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }).click();
  await page.locator("#sync-join").fill(code);
  await page.getByRole("button", { name: "Sync this device" }).click();
}

export async function addTask(page: Page, title: string): Promise<void> {
  const input = page.getByLabel("New task");
  await input.fill(title);
  await input.press("Enter");
  await expect(taskCard(page, title)).toBeVisible();
}

export const taskCard = (page: Page, title: string) =>
  page.getByRole("article").getByRole("button", { name: title, exact: true });

/** Records every text the status pill shows from now on (survives until the page is closed). */
export async function recordPill(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __pill: string[] };
    w.__pill = [];
    const read = () => document.querySelector('[data-testid="sync-status"]')?.textContent ?? "";
    w.__pill.push(read());
    new MutationObserver(() => {
      const t = read();
      if (t !== w.__pill[w.__pill.length - 1]) w.__pill.push(t);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

export const pillHistory = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __pill: string[] }).__pill);
