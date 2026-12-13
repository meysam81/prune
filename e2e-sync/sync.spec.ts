import type { Page } from "@playwright/test";
import { boardOf, makeTask } from "../src/board/lib/test-fixtures";
import { LIMITS, toDoc } from "../src/board/lib/model";
import { SYNC_MSG } from "../src/sync/messages";
import { API, expect, test } from "./fixtures";
import { holdUploadSlots, putSealedBoard } from "./raw";
import {
  addTask,
  closeSync,
  pillHistory,
  recordPill,
  confirmKit,
  dialog,
  joinWith,
  message,
  openApp,
  openSync,
  pill,
  readKit,
  showKit,
  syncNow,
  taskCard,
  thirdGroup,
  turnOn,
  waitSynced,
} from "./helpers";

const MERGED = "Sync is on. Your synced board is now on this device, merged with what was here.";
const ELSEWHERE =
  "Sync was turned on from another tab, with that tab's Recovery Kit. The kit shown here was not used and will not work: keep the other one, or replace the Recovery Kit below.";
const BOARD = `${API}/api/v1/board`;
/** `"<ver>.<n>"`: the validator the real server speaks (spec 6, owner decision E1). */
const VALIDATOR = /^"\d+\.[A-Za-z0-9_-]{16}"$/;

/**
 * B learns the board is gone either from its own poll or from "Sync now", whichever is first: when
 * the poll won, the dialog already shows the three choices and has no "Sync now" button.
 */
async function provokeGone(b: Page): Promise<void> {
  const syncNowButton = b.getByRole("button", { name: "Sync now" });
  const choices = b.getByRole("button", { name: "Turn off sync here" });
  await expect(syncNowButton.or(choices)).toBeVisible();
  // The poll can win between the look and the click: the button is then gone, which is fine.
  if (await syncNowButton.isVisible())
    await syncNowButton.click({ timeout: 2_000 }).catch(() => {});
  await expect(choices).toBeVisible();
}

const failCreates = (page: Page) =>
  page.route(BOARD, (route) =>
    route.request().method() === "PUT" ? route.abort() : route.fallback(),
  );

test("turn on, still Synced after a reload (the IndexedDB round trip)", async ({
  page,
  device,
}) => {
  await openApp(page);
  await turnOn(page);
  await page.reload();
  await waitSynced(page);
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
});

test("a device with no sync marker shows no pause and creates no prune-sync database", async ({
  page,
  device,
}) => {
  await openApp(page);
  await page.waitForTimeout(1500);
  const names = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(names).not.toContain("prune-sync");
  await expect(pill(page)).toHaveText("");
  await expect(page.getByText("Paused")).toHaveCount(0);
  expect(device.calls).toEqual([]); // sync off: not one request to the API
});

test("the poll and Sync now send the real validator and are answered 304", async ({
  page,
  device,
}) => {
  await openApp(page);
  await turnOn(page);
  await syncNow(page);
  await syncNow(page);
  const gets = device.board("GET");
  expect(gets.length).toBeGreaterThanOrEqual(2);
  for (const g of gets) {
    expect(g.inm).toMatch(VALIDATOR);
    expect(g.status).toBe(304);
  }
});

test("a create that never reaches the server finishes on the next open, with one board", async ({
  page,
  device,
}) => {
  await openApp(page);
  await failCreates(page);
  const code = await showKit(page);
  await confirmKit(page, code);
  await expect(message(page)).toHaveText(
    "Couldn't reach the server. prune will finish turning on sync when you're back online.",
  );
  // The create went out and never came back; other aborted requests (a cancelled challenge) do not matter.
  await expect.poll(() => device.failed).toContain("PUT /api/v1/board");
  expect(device.board("PUT")).toEqual([]);
  await page.unroute(BOARD);
  await page.reload();
  await waitSynced(page);
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
});

test("a second tab opened after turn-on is Synced and sends no create (navigator.locks)", async ({
  context,
  device,
}) => {
  const a = await context.newPage();
  await openApp(a);
  await turnOn(a);
  const b = await context.newPage();
  await openApp(b);
  await waitSynced(b);
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
  await Promise.all([a.reload(), b.reload()]);
  await waitSynced(a);
  await waitSynced(b);
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
});

// Found by this suite (F1) and fixed in prune#12: a tab that is open while a sibling turns sync on
// used to stay on "Syncing" until the 60 s poll.
test("a tab that was open before another tab turned sync on becomes Synced promptly", async ({
  context,
}) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await openApp(b);
  await turnOn(a);
  await waitSynced(b);
});

test("two tabs resume one pending create: exactly one create reaches the server", async ({
  context,
  device,
}) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await failCreates(a);
  const code = await showKit(a);
  await confirmKit(a, code);
  await expect(message(a)).toContainText("Couldn't reach the server");
  await a.unroute(BOARD);
  await openApp(b);
  // Both tabs find the pending record at load; only the one that takes the lock may run it.
  await Promise.all([a.reload(), b.reload()]);
  await expect
    .poll(async () => [await pill(a).textContent(), await pill(b).textContent()].join("|"))
    .toContain("Synced");
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
});

test("the second device enters the kit: the boards merge, and a task from each side survives", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  await addTask(page, "from A");
  const code = await turnOn(page);
  await closeSync(page);

  const bDev = await newDevice();
  const b = await bDev.context.newPage();
  await openApp(b);
  await addTask(b, "from B, before joining");
  await joinWith(b, code);
  await expect(message(b)).toHaveText(MERGED);
  await closeSync(b);
  await expect(taskCard(b, "from A")).toBeVisible();
  await expect(taskCard(b, "from B, before joining")).toBeVisible();
  await waitSynced(b);

  await syncNow(page);
  await expect(taskCard(page, "from B, before joining")).toBeVisible();
  await expect(taskCard(page, "from A")).toHaveCount(1);
});

test("both devices edit, both press Sync now: each shows both tasks exactly once", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  const code = await turnOn(page);
  await closeSync(page);
  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await waitSynced(b);
  await closeSync(b);

  await addTask(page, "from A");
  await addTask(b, "from B");
  await syncNow(page);
  await syncNow(b);
  await syncNow(page);
  for (const p of [page, b]) {
    await expect(taskCard(p, "from A")).toHaveCount(1);
    await expect(taskCard(p, "from B")).toHaveCount(1);
  }
});

// Nothing but the poll brings the task over: the 2 s push debounce, one 5 s poll, the round trips.
test("a task added on one device shows on the other within seconds, with no reload and no Sync now", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  const code = await turnOn(page);
  await closeSync(page);
  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await waitSynced(b);
  await closeSync(b);
  const mark = (p: typeof page) =>
    p.evaluate(() => void ((window as unknown as { __tab?: number }).__tab = 1));
  const marked = (p: typeof page) =>
    p.evaluate(() => (window as unknown as { __tab?: number }).__tab);
  await mark(page);
  await mark(b);

  await addTask(page, "live from A");
  await expect(taskCard(b, "live from A")).toBeVisible();
  await addTask(b, "live from B");
  await expect(taskCard(page, "live from B")).toBeVisible();

  expect(await marked(page), "A was never reloaded").toBe(1);
  expect(await marked(b), "B was never reloaded").toBe(1);
  for (const p of [page, b]) {
    await expect(taskCard(p, "live from A")).toHaveCount(1);
    await expect(taskCard(p, "live from B")).toHaveCount(1);
  }
});

test("a push that loses the race is answered 409 with the board, merged and pushed again", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  const code = await turnOn(page);
  await closeSync(page);
  const bDev = await newDevice();
  const b = await bDev.context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await waitSynced(b);
  await closeSync(b);

  // B reads the board, then waits: A pushes in between, so B's push is stale.
  let release!: () => void;
  const aPushed = new Promise<void>((r) => (release = r));
  let read!: () => void;
  const bRead = new Promise<void>((r) => (read = r));
  await b.route(BOARD, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    read();
    await aPushed;
    return route.fulfill({ response: res });
  });
  await recordPill(b);
  await addTask(b, "from B");
  await bRead;
  await addTask(page, "from A");
  await syncNow(page);
  release();
  await expect.poll(() => bDev.board("PUT").map((c) => c.status)).toEqual([409, 200]);
  // The 409 carried the board: the client merges it and pushes at once. It does not treat the answer
  // as a lost connection (no "Offline", no back-off, no second GET between the two PUTs).
  const board = bDev.calls.filter((c) => c.path === "/api/v1/board");
  const lost = board.findIndex((c) => c.status === 409);
  expect(board[lost + 1]).toMatchObject({ method: "PUT", status: 200 });
  expect((await pillHistory(b)).filter((t) => /Offline/.test(t))).toEqual([]);
  await expect(taskCard(b, "from A")).toBeVisible();
  await syncNow(page);
  await expect(taskCard(page, "from B")).toBeVisible();
});

test("replacing the kit on A: B is told the board is gone, enters the new kit, and a task reaches A", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  const code = await turnOn(page);
  await closeSync(page);
  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await waitSynced(b);
  await closeSync(b);

  await openSync(page);
  await page.getByRole("button", { name: "Replace Recovery Kit" }).click();
  const fresh = await readKit(page);
  expect(fresh).not.toBe(code);
  await confirmKit(page, fresh);
  await expect(message(page)).toHaveText("Recovery Kit replaced");
  // The new kit is gone from the screen the moment it is in use.
  await expect(page.getByTestId("kit-code")).toHaveCount(0);
  expect(
    await page.evaluate((g) => document.documentElement.outerHTML.includes(g), thirdGroup(fresh)),
  ).toBe(false);
  await closeSync(page);

  await openSync(b);
  await provokeGone(b);
  await expect(b.getByRole("button", { name: "Upload this device's board again" })).toBeVisible();
  await expect(b.getByRole("button", { name: "Enter a new Recovery Kit" })).toBeVisible();
  await expect(b.getByRole("button", { name: "Turn off sync here" })).toBeVisible();
  await b.getByRole("button", { name: "Enter a new Recovery Kit" }).click();
  await b.locator("#sync-join").fill(fresh);
  await b.getByRole("button", { name: "Sync this device" }).click();
  await expect(dialog(b).getByTestId("sync-message")).toBeVisible();
  await closeSync(b);
  await waitSynced(b);
  await addTask(b, "after the replace");
  await syncNow(b);
  await syncNow(page);
  await expect(taskCard(page, "after the replace")).toBeVisible();
});

test("deleting the board on A: B pauses, turns sync off and keeps its board", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  await addTask(page, "kept everywhere");
  const code = await turnOn(page);
  await closeSync(page);
  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await waitSynced(b);
  await closeSync(b);

  await openSync(page);
  await page.getByLabel("Type delete to confirm").fill("delete");
  await page.getByRole("button", { name: "Delete my synced board" }).click();
  await expect(page.getByRole("button", { name: "Turn on sync" })).toBeVisible();
  await closeSync(page);

  await openSync(b);
  await provokeGone(b);
  await b.getByRole("button", { name: "Turn off sync here" }).click();
  await closeSync(b);
  await expect(taskCard(b, "kept everywhere")).toBeVisible();
  await expect(pill(b)).toHaveText("");
  await expect(taskCard(page, "kept everywhere")).toBeVisible();
});

test("sync turned on without a reload: the next edit reaches the server and the other device", async ({
  page,
  device,
  newDevice,
}) => {
  await openApp(page);
  const code = await turnOn(page);
  await closeSync(page);
  await addTask(page, "added right after turning on");
  await expect.poll(() => device.board("PUT").map((c) => c.status)).toEqual([201, 200]);
  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await closeSync(b);
  await expect(taskCard(b, "added right after turning on")).toBeVisible();
});

test("a wiped sync database shows the stopped state; the own kit restores it", async ({
  page,
  context,
}) => {
  await openApp(page);
  const code = await turnOn(page);
  await closeSync(page);
  const other = await context.newPage();
  await other.goto("/404.html");
  await page.close();
  await other.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const r = indexedDB.deleteDatabase("prune-sync");
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
        r.onblocked = () => reject(new Error("blocked"));
      }),
  );
  await openApp(other);
  await expect(pill(other)).toContainText("Sync stopped on this device; enter your Recovery Kit");
  await openSync(other);
  await other.locator("#sync-join").fill(code);
  await other.getByRole("button", { name: "Sync this device" }).click();
  await expect(message(other)).toHaveText("Sync is on.");
  await waitSynced(other);
});

test("a replayed proof of work is refused once, the client renews it and the create succeeds", async ({
  page,
  newDevice,
  device,
}) => {
  // Record a challenge answer that a first device spends.
  let recorded: string | null = null;
  await page.route(`${API}/api/v1/altcha/challenge`, async (route) => {
    const res = await route.fetch();
    recorded ??= await res.text();
    await route.fulfill({ response: res });
  });
  await openApp(page);
  await turnOn(page);
  expect(recorded).not.toBeNull();

  const dev = await newDevice();
  const p = await dev.context.newPage();
  let served = 0;
  await p.route(`${API}/api/v1/altcha/challenge`, async (route) => {
    served += 1;
    if (served === 1)
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { date: new Date().toUTCString() },
        body: recorded!,
      });
    else await route.fallback();
  });
  await openApp(p);
  await turnOn(p);
  expect(dev.board("PUT").map((c) => c.status)).toEqual([400, 201]);
  void device;
});

test("a board in the largest bucket turns on, syncs and joins within the body and response caps", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  // A board of the current schema, made by the product's own helpers: 40 tasks with the longest
  // allowed bodies, so that the sealed document needs the largest padded size.
  const big = toDoc(
    boardOf(
      Array.from({ length: 40 }, (_, i) =>
        makeTask({ title: `big ${i}`, body: String(i % 10).repeat(LIMITS.body) }),
      ),
    ),
  );
  await page.evaluate((text) => localStorage.setItem("prune:board", text), JSON.stringify(big));
  let bodyBytes = 0;
  page.on("request", (r) => {
    if (r.url() === BOARD && r.method() === "PUT") bodyBytes = r.postDataBuffer()?.length ?? 0;
  });
  await page.reload();
  const code = await turnOn(page);
  await closeSync(page);
  // 512 KiB of ciphertext as base64 is about 700,000 bytes: past the 600,000 of the next size down.
  expect(bodyBytes).toBeGreaterThan(690_000);
  expect(bodyBytes).toBeLessThanOrEqual(786_432);
  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await closeSync(b);
  await expect(taskCard(b, "big 39")).toBeVisible();
});

test("a wrong kit says no board matches", async ({ page, context }) => {
  await openApp(page);
  const never = await showKit(page); // a kit nobody turned on
  await closeSync(page);
  const other = await context.newPage();
  await openApp(other);
  await joinWith(other, never);
  await expect(message(other)).toHaveText(
    "No board matches this code. Check the code, or the board may have been deleted.",
  );
});

test("a browser without Ed25519 gets 'Sync needs a newer browser' and a working board", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const real = SubtleCrypto.prototype.generateKey;
    SubtleCrypto.prototype.generateKey = function (
      this: SubtleCrypto,
      alg: AlgorithmIdentifier,
      ...rest: unknown[]
    ) {
      const name = typeof alg === "string" ? alg : alg.name;
      if (name === "Ed25519") return Promise.reject(new DOMException("no", "NotSupportedError"));
      return (real as (...a: unknown[]) => Promise<CryptoKeyPair>).call(this, alg, ...rest);
    } as typeof real;
  });
  await openApp(page);
  await openSync(page);
  await expect(page.getByText("Sync needs a newer browser").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on sync" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Already syncing? Enter your Recovery Kit." }),
  ).toBeDisabled();
  await closeSync(page);
  await addTask(page, "still works");
});

test("a kit shown in one tab while another turns sync on is told it will not work, by itself", async ({
  context,
  device,
}) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await openApp(b);
  await showKit(a); // never confirmed: this kit is not the board's
  await turnOn(b);
  // No Continue: the tab watches for the other tab's turn-on and moves to the manage view.
  await expect(message(a)).toHaveText(ELSEWHERE);
  await expect(a.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
});

test("two tabs press Continue together: one board is created", async ({ context, device }) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await openApp(b);
  const [ca, cb] = [await showKit(a), await showKit(b)];
  await a.getByLabel(/Third group/).fill(thirdGroup(ca));
  await b.getByLabel(/Third group/).fill(thirdGroup(cb));
  await Promise.all([
    a.getByRole("button", { name: "Continue" }).click(),
    b.getByRole("button", { name: "Continue" }).click(),
  ]);
  await expect
    .poll(async () => [await pill(a).textContent(), await pill(b).textContent()].join("|"))
    .toContain("Synced");
  expect(device.board("PUT").map((c) => c.status)).toEqual([201]);
});

// Found by this suite (F3) and fixed in prune#12: the real create takes a moment, so the loser's
// second turn-on is read while the winner's `pending` record exists. The create is held until B has
// answered, so that the order does not depend on timing.
test("a turn-on that loses the race while the winner's create is in flight is told so", async ({
  context,
}) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await openApp(b);
  const [ca, cb] = [await showKit(a), await showKit(b)];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let inFlight!: () => void;
  const reached = new Promise<void>((r) => (inFlight = r));
  await a.route(BOARD, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    inFlight();
    await held;
    return route.fallback();
  });
  await a.getByLabel(/Third group/).fill(thirdGroup(ca));
  await a.getByRole("button", { name: "Continue" }).click();
  await reached;
  await b.getByLabel(/Third group/).fill(thirdGroup(cb));
  await b.getByRole("button", { name: "Continue" }).click();
  // Let B's own check run while A's create is still in flight, then let A finish.
  await expect(message(b)).toBeVisible();
  release();
  await expect(message(b)).toHaveText(ELSEWHERE);
  await expect(b.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
});

test("busy upload slots (the push is answered 503, Retry-After 1) keep the status on Syncing, never Offline, and sync recovers", async ({
  page,
  device,
  ip,
}) => {
  await openApp(page);
  await turnOn(page);
  await closeSync(page);
  await addTask(page, "before the slots fill");
  await syncNow(page); // this edit is on the server before the slots fill
  await addTask(page, "pushed once the slots free");
  await recordPill(page);
  const releases = await holdUploadSlots(ip);
  try {
    await openSync(page);
    await page.getByRole("button", { name: "Sync now" }).click();
    // The push is refused while the slots are held; free them once the server has said so.
    await expect.poll(() => device.calls.filter((c) => c.status === 503).length).toBeGreaterThan(0);
  } finally {
    for (const r of releases) r();
  }
  const busy = device.calls.filter((c) => c.status === 503);
  expect(busy[0]!.retryAfter).toBe("1");
  await waitSynced(page, 30_000);
  // Every status the pill showed, from the first mutation to the last: a 503 is never "Offline".
  expect((await pillHistory(page)).filter((t) => /Offline|Paused/.test(t))).toEqual([]);
  // The push the server refused went through once the slots were free.
  await expect.poll(() => device.board("PUT").at(-1)?.status).toBe(200);
  expect(
    device
      .board("PUT")
      .map((c) => c.status)
      .slice(0, 2),
  ).toEqual([201, 200]);
});

test.describe("a device clock that is wrong", () => {
  const skew =
    (ms: number) =>
    async ({ page }: { page: Page }) =>
      page.addInitScript((offset) => {
        const real = Date.now.bind(Date);
        Date.now = () => real() + offset;
      }, ms);

  test("an hour ahead: the server's 401 teaches the client the offset and the create goes through", async ({
    page,
    device,
  }) => {
    await skew(3_600_000)({ page });
    await openApp(page);
    // The notice is a toast that goes away by itself: start waiting before the flow that causes it.
    const notice = page
      .getByText("This device's clock is off; prune is correcting for it.")
      .waitFor();
    notice.catch(() => undefined); // reported by the await below, not as an unhandled rejection
    await turnOn(page);
    await notice;
    const statuses = device.board("PUT").map((c) => c.status);
    expect(statuses).toEqual([401, 201]);
  });

  test("two days ahead: sync pauses and says so, nothing is stored on the server", async ({
    page,
    device,
  }) => {
    await skew(2 * 86_400_000)({ page });
    await openApp(page);
    const code = await showKit(page);
    await confirmKit(page, code);
    await expect(message(page)).toHaveText(
      "This device's clock and the sync server disagree by more than a day.",
    );
    expect(device.board("PUT").every((c) => c.status === 401)).toBe(true);
  });
});

test("the sixth create from one address is refused 429 and the dialog says so", async ({
  newDevice,
  ip, // the test's own address: the five creates below are all it gets
}) => {
  for (let i = 0; i < 5; i++) {
    const d = await newDevice({ ip });
    const page = await d.context.newPage();
    await openApp(page);
    await turnOn(page);
    expect(d.board("PUT").map((c) => c.status)).toEqual([201]);
  }
  const d = await newDevice({ ip });
  const page = await d.context.newPage();
  await openApp(page);
  await confirmKit(page, await showKit(page));
  await expect(message(page)).toHaveText(SYNC_MSG.out.rate);
  expect(d.board("PUT").map((c) => c.status)).toEqual([429]);
  expect(Number(d.board("PUT")[0]!.retryAfter)).toBeGreaterThan(0);
  await expect(pill(page)).not.toContainText("Synced");
});

test("once sync is on, the Recovery Kit is nowhere in the page or its storage", async ({
  page,
}) => {
  await openApp(page);
  const code = await turnOn(page); // the dialog is still open, on its manage view
  const kitAnywhere = () =>
    page.evaluate((groups) => {
      const where = [
        document.documentElement.outerHTML,
        JSON.stringify({ ...localStorage }),
        JSON.stringify({ ...sessionStorage }),
      ].join("\n");
      return groups.filter((g) => where.includes(g));
    }, code.split("-"));
  await expect(page.getByTestId("kit-code")).toHaveCount(0);
  expect(await kitAnywhere()).toEqual([]);
  await closeSync(page);
  await page.reload();
  await waitSynced(page);
  expect(await kitAnywhere()).toEqual([]);
});

const chip = (p: Page, title: string) =>
  p
    .getByRole("article")
    .filter({ has: p.getByRole("button", { name: title, exact: true }) })
    .locator("[data-due-kind]");

async function setDue(p: Page, title: string, date: string): Promise<void> {
  await taskCard(p, title).click();
  await p.locator("#panel-due").fill(date);
  await p.locator("#panel-due").blur();
  await expect(p.locator("#panel-due")).toHaveValue(date);
  await p.keyboard.press("Escape");
}

test("a due date set on one device reaches the other, and a change comes back", async ({
  page,
  newDevice,
}) => {
  await openApp(page);
  await addTask(page, "pay the rent");
  const code = await turnOn(page);
  await closeSync(page);
  await setDue(page, "pay the rent", "2027-03-14");
  const chipA = await chip(page, "pay the rent").textContent();
  expect(chipA).toBeTruthy();
  await syncNow(page);

  const b = await (await newDevice()).context.newPage();
  await openApp(b);
  await joinWith(b, code);
  await closeSync(b);
  await expect(chip(b, "pay the rent")).toHaveText(chipA!);

  await setDue(b, "pay the rent", "2027-04-02");
  await expect(chip(b, "pay the rent")).not.toHaveText(chipA!);
  const chipB = (await chip(b, "pay the rent").textContent())!;
  await syncNow(b);
  await syncNow(page);
  await expect(chip(page, "pay the rent")).toHaveText(chipB);
});

test("an older (schema 2) board on the server opens on a new device: no task lost, none dated", async ({
  page,
  request,
  ip,
}) => {
  const titles = ["old one", "old two", "old three"];
  const current = toDoc(boardOf(titles.map((title) => makeTask({ title }))));
  const v2 = {
    ...current,
    schemaVersion: 2,
    tasks: current.tasks.map(({ due: _due, ...task }) => task),
  };
  expect(v2.tasks.every((t) => !("due" in t))).toBe(true);
  const code = await putSealedBoard(request, ip, v2);

  await openApp(page);
  await joinWith(page, code);
  await expect(message(page)).toHaveText(SYNC_MSG.out.on);
  await closeSync(page);
  for (const t of titles) await expect(taskCard(page, t)).toBeVisible();
  await expect(page.locator("[data-due-kind]")).toHaveCount(0);
  await waitSynced(page);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("prune:board")!));
  expect(stored.schemaVersion).toBe(3);
  expect(stored.tasks.map((t: { due: unknown }) => t.due)).toEqual([null, null, null]);
});
