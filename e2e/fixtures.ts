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
