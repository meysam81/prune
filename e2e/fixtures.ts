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
