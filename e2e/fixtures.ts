import { test as base, expect } from "@playwright/test";

export const test = base.extend<{ consoleGuard: void }>({
  consoleGuard: [
    async ({ context }, use) => {
      const errors: string[] = [];
      context.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      context.on("weberror", (err) => {
        errors.push(String(err.error()));
      });
      await use();
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function seedBoard(page, doc) {
  await page.goto("/app/");
  await page.evaluate((json) => localStorage.setItem("prune:board", json), JSON.stringify(doc));
  await page.reload();
}

/** Every write throws a quota error until `freeStorage`, as a full localStorage does. */
export const fillStorage = (page) =>
  page.evaluate(() => {
    window.realSetItem ??= Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException("Storage is full.", "QuotaExceededError");
    };
  });
export const freeStorage = (page) =>
  page.evaluate(() => {
    Storage.prototype.setItem = window.realSetItem;
  });

/**
 * The visible fields whose text is under 16px. iOS zooms the page in when one of them takes
 * focus, and leaves it zoomed.
 */
export const fieldsUnder16px = (page) =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "input:not([type=checkbox], [type=file]), select, textarea",
      ),
    )
      .filter((el) => el.checkVisibility())
      .map((el) => `${el.id || el.tagName} ${getComputedStyle(el).fontSize}`)
      .filter((line) => parseFloat(line.split(" ")[1]) < 16),
  );
