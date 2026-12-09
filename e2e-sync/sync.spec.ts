import type { Page } from "@playwright/test";
import { API, expect, test } from "./fixtures";
import { holdTransferSlots } from "./raw";
import {
  addTask,
  closeSync,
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
  await expect.poll(() => device.failed).toEqual(["PUT /api/v1/board"]);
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

// FINDING F1: a tab that is open while a sibling turns sync on (its start() runs while the sibling's
// flow holds the lock) shows "Syncing" until the 60 s poll: nothing re-runs it when the flow ends.
// The tab that loses the lock at a reload does the same, but only when it loses: not deterministic.
test("a tab that was open before another tab turned sync on becomes Synced promptly", async ({
  context,
}) => {
  test.fail(
    true,
    "F1: the tab stays on Syncing until the 60 s poll (start() lost the flow lock and nothing retries)",
  );
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await openApp(b);
  await turnOn(a);
  await waitSynced(b, 10_000);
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
  await addTask(b, "from B");
  await bRead;
  await addTask(page, "from A");
  await syncNow(page);
  release();
  await expect.poll(() => bDev.board("PUT").map((c) => c.status)).toEqual([409, 200]);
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
  await closeSync(page);

  await openSync(b);
  await b.getByRole("button", { name: "Sync now" }).click();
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
  await b.getByRole("button", { name: "Sync now" }).click();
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
  await page.evaluate(() => {
    const stamp = "2026-12-01T09:00:00.000Z";
    const tasks = Array.from({ length: 40 }, (_, i) => ({
      id: crypto.randomUUID(),
      projectId: "inbox",
      title: `big ${i}`,
      body: String(i % 10).repeat(10_000),
      priority: null,
      status: "todo",
      createdAt: stamp,
      updatedAt: stamp,
      startedAt: null,
      completedAt: null,
      deletedAt: null,
    }));
    const projects = [
      { id: "inbox", name: "Inbox", createdAt: stamp, updatedAt: stamp, deletedAt: null },
    ];
    localStorage.setItem("prune:board", JSON.stringify({ schemaVersion: 1, projects, tasks }));
  });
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

test("a kit shown in one tab while another turns sync on is told it will not work", async ({
  context,
  device,
}) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await openApp(a);
  await openApp(b);
  const code = await showKit(a);
  await turnOn(b);
  await a.getByLabel(/Third group/).fill(thirdGroup(code));
  await a.getByRole("button", { name: "Continue" }).click();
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

// FINDING F3: the real create takes a moment (proof of work, a round trip), and the loser's refusal
// is read while the winner's `pending` record still exists, so the store shows the "still finishing
// something" sentence instead of the lost-race sentence (owner decision 6b) and leaves the kit that
// will not work on screen. Whether B's check runs before or after A's create ends decides it, so
// the create is held until B has answered.
test("a turn-on that loses the race while the winner's create is in flight is told so", async ({
  context,
}) => {
  test.fail(
    true,
    "F3: the loser is told 'still finishing something' and keeps the unusable kit on screen",
  );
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
  await message(b)
    .waitFor({ timeout: 3_000 })
    .catch(() => undefined);
  release();
  await expect(message(b)).toHaveText(ELSEWHERE);
  await expect(b.getByRole("button", { name: "Replace Recovery Kit" })).toBeVisible();
});

test("a busy transfer gate (503, Retry-After 1) keeps the status on Syncing, never Offline, and sync recovers", async ({
  page,
  device,
  ip,
}) => {
  await openApp(page);
  await turnOn(page);
  await closeSync(page);
  await addTask(page, "waits for the gate");
  await syncNow(page); // the edit is on the server before the gate closes
  await addTask(page, "pushed once the gate opens");
  const releases = await holdTransferSlots(ip);
  const seen = new Set<string>();
  try {
    await openSync(page);
    await page.getByRole("button", { name: "Sync now" }).click();
    await expect.poll(() => device.calls.filter((c) => c.status === 503).length).toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) {
      seen.add((await pill(page).textContent()) ?? "");
      await page.waitForTimeout(250);
    }
  } finally {
    for (const r of releases) r();
  }
  const busy = device.calls.filter((c) => c.status === 503);
  expect(busy[0]!.retryAfter).toBe("1");
  expect([...seen].filter((t) => /Offline|Paused/.test(t))).toEqual([]);
  await waitSynced(page, 30_000);
  // The push the gate refused went through once it opened.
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
    await turnOn(page);
    const statuses = device.board("PUT").map((c) => c.status);
    expect(statuses).toEqual([401, 201]);
    await expect(
      page.getByText("This device's clock is off; prune is correcting for it."),
    ).toBeVisible();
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
