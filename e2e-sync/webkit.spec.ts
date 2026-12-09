import { expect, test } from "./fixtures";
import { addTask, closeSync, joinWith, openApp, taskCard, turnOn, waitSynced } from "./helpers";

// WebKit only (see playwright.sync.config.ts). The one client defect of wave 1, a signing seed WebKit
// refuses, was WebKit-only, so the whole turn-on path (key derivation, Ed25519, the ALTCHA worker,
// IndexedDB) and the join path run here. Self-contained: no state shared with sync.spec.ts.
test("turn on, reload, and a second device joins with the kit", async ({ page, newDevice }) => {
  await openApp(page);
  await addTask(page, "from WebKit");
  const code = await turnOn(page);
  await closeSync(page);
  await page.reload();
  await waitSynced(page);

  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await closeSync(b);
  await expect(taskCard(b, "from WebKit")).toBeVisible();
  await waitSynced(b);
});

test("three more turn-ons with new kits all reach Synced", async ({ newDevice }) => {
  for (let i = 0; i < 3; i++) {
    const d = await newDevice();
    const page = await d.context.newPage();
    await openApp(page);
    await turnOn(page);
    await expect(d.board("PUT").map((c) => c.status)).toEqual([201]);
  }
});
