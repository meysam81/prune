import { describe, expect, test, vi } from "vitest";
import { KEYS, type KV } from "../../board/lib/kv";
import { SCHEMA_VERSION, toDoc, type BoardDoc } from "../../board/lib/model";
import { boardOf, makeTask, memoryKV } from "../../board/lib/test-fixtures";
import { ApiError } from "../../lib/api";
import { sealBoard } from "../crypto/envelope";
import { deriveBoardKeys } from "../crypto/keys";
import { clearMarker, readMarker } from "../marker";
import { setHold, clearHold } from "../hold";
import type { BoardState, SyncStore } from "../store/types";
import { openRemote } from "./open";
import { createFakeServer } from "./fake-api";
import { createBoardTransport } from "./transport";
import { createEngine, PAUSED_POLL_MS, POLL_MS } from "./engine";
import { attach, attachBare, bareRig, okJob, rig, type Rig } from "./rig";
import { writeMarker } from "../marker";
import { fakeTimers, newDevice, seedDevice, testSecret } from "./test-support";

const kind = (r: Rig) => r.engine.status().kind;
const pausedReason = (r: Rig) => {
  const s = r.engine.status();
  return s.kind === "paused" ? s.reason : null;
};
const titlesOf = (doc: BoardDoc) => doc.tasks.map((t) => t.title).sort();

async function serverDoc(r: Rig): Promise<BoardDoc> {
  const env = r.server.board(r.keys.boardId)!;
  const out = await openRemote(env, r.keys);
  if (!out.ok) throw new Error("server doc unreadable");
  return out.doc;
}

const state = (r: Rig) => r.dev.store.loadState(r.keys.boardId);

describe("push and pull", () => {
  test("a local commit uploads once; lastServerDoc is what was pushed, not what came after sealing", async () => {
    let injected = false;
    let r!: Rig;
    r = await rig({
      before: (m) => {
        if (m === "PUT" && !injected) {
          injected = true;
          r.dev.port.add("late");
        }
      },
    });
    r.dev.port.add("first");
    await r.engine.syncNow();
    expect(r.puts()).toBe(1);
    expect((await state(r))!.lastServerDoc!.tasks.map((t) => t.title)).toEqual(["first"]);
    expect(kind(r)).toBe("synced");
    await r.engine.syncNow();
    expect(r.puts()).toBe(2);
    expect(titlesOf(await serverDoc(r))).toEqual(["first", "late"]);
  });

  test("no change means no PUT, only a conditional GET answered 304", async () => {
    const r = await rig();
    r.dev.port.add("a");
    await r.engine.syncNow();
    const before = r.puts();
    r.seen.length = 0;
    await r.engine.syncNow();
    expect(r.puts()).toBe(before);
    expect(r.seen).toEqual([{ method: "GET", status: 304 }]);
  });

  test("a 409 merges and pushes again only when something is left to push", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const b = attach(newDevice(), server, a.keys);
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    a.dev.port.add("from a");
    b.dev.port.add("from b");
    let first = true;
    const a2 = attach(a.dev, server, a.keys, {
      before: async (m) => {
        if (m === "PUT" && first) {
          first = false;
          await b.engine.syncNow();
        }
      },
    });
    await a2.engine.syncNow();
    expect(a2.seen.filter((s) => s.method === "PUT").map((s) => s.status)).toEqual([409, 200]);
    expect(titlesOf(await serverDoc(a))).toEqual(["from a", "from b"]);
    expect(titlesOf(a.dev.port.doc())).toEqual(["from a", "from b"]);
  });

  test("a 409 whose merge leaves nothing to push sends no second PUT", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const b = attach(newDevice(), server, a.keys);
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    a.dev.port.add("same");
    b.dev.port.mergeRemote(a.dev.port.doc());
    let first = true;
    const a2 = attach(a.dev, server, a.keys, {
      before: async (m) => {
        if (m === "PUT" && first) {
          first = false;
          await b.engine.syncNow();
        }
      },
    });
    await a2.engine.syncNow();
    expect(a2.seen.filter((s) => s.method === "PUT").map((s) => s.status)).toEqual([409]);
    expect(kind(a2)).toBe("synced");
  });
});

describe("a device that never turned sync on", () => {
  const broken = (): SyncStore => ({
    ...newDevice().store,
    loadPending: () => Promise.reject(new DOMException("denied", "UnknownError")),
  });

  test("a failing store is off, not paused, and makes no request", async () => {
    const r = bareRig({ dev: newDevice(undefined, { store: broken() }) });
    await r.engine.start();
    expect(r.engine.status()).toEqual({ kind: "off" });
    expect(r.statuses.some((s) => s.kind === "paused")).toBe(false);
    expect(r.seen).toEqual([]);
  });

  test("with a marker the same failure still pauses with error", async () => {
    const r = bareRig({ dev: newDevice(undefined, { store: broken() }) });
    writeMarker(r.dev.kv, { v: 1, boardId: "F0E48QNTG6MN1BRCVDQRVQX86M", state: "on" });
    await r.engine.start();
    expect(r.engine.status()).toEqual({ kind: "paused", reason: "error" });
  });
});

describe("the content-bound validator", () => {
  const tag = (e: { ver: number; n: string }) => `"${e.ver}.${e.n}"`;
  /** One more ordinary poll: it must carry the validator of what the server holds and get 304. */
  async function expectValidated(r: { engine: Rig["engine"]; server: Rig["server"] }, id: string) {
    await r.engine.syncNow();
    expect(r.server.gets.at(-1)).toEqual({ ifNoneMatch: tag(r.server.board(id)!), status: 304 });
  }

  test("a restored board with the same ver and another nonce is pulled and merged on the next ordinary poll", async () => {
    const r = await rig();
    await r.engine.syncNow(); // an ordinary poll: 304, state holds ver 1 and its nonce
    const before = r.server.board(r.keys.boardId)!;
    expect(r.server.gets.at(-1)).toEqual({ ifNoneMatch: tag(before), status: 304 });
    const restored = await sealBoard({
      doc: toDoc(boardOf([makeTask({ title: "theirs", body: "" })])),
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: before.ver,
    });
    expect(restored.ver).toBe(before.ver);
    expect(restored.n).not.toBe(before.n);
    r.server.rollback(r.keys.boardId, restored);
    r.dev.port.add("mine");
    await r.engine.syncNow(); // no start() in between
    // The poll carried the OLD validator and was answered 200, not 304.
    expect(r.server.gets.at(-1)).toEqual({ ifNoneMatch: tag(before), status: 200 });
    expect(titlesOf(r.dev.port.doc())).toEqual(["mine", "theirs"]);
    expect(r.server.board(r.keys.boardId)!.ver).toBe(before.ver + 1);
    expect(titlesOf(await serverDoc(r))).toEqual(["mine", "theirs"]);
    await expectValidated(r, r.keys.boardId); // the next poll sends the new validator
  });

  test('after a pull, a 409, this device\'s own PUT, a turn-on create and a join the next poll sends If-None-Match "<ver>.<n>" and is answered 304', async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const id = a.keys.boardId;
    const devB = newDevice();
    await seedDevice(devB, server, await testSecret(0), { create: false });
    let racing = false;
    const b = attach(devB, server, a.keys, {
      before: async (m) => {
        if (m === "PUT" && racing) {
          racing = false;
          a.dev.port.add("a3"); // a pushes between b's GET and b's PUT
          await a.engine.syncNow();
        }
      },
    });
    // own PUT
    a.dev.port.add("a1");
    await a.engine.syncNow();
    await expectValidated(a, id);
    // pull (b has no state yet)
    await b.engine.syncNow();
    await expectValidated(b, id);
    // 409
    b.dev.port.add("b1");
    racing = true;
    await b.engine.syncNow();
    expect(b.seen.some((s) => s.status === 409)).toBe(true);
    await expectValidated(b, id);
    // turn-on create (a new board on the same server)
    const c = bareRig({ server, altcha: okJob });
    const secretC = await testSecret(3);
    expect((await c.engine.turnOn(secretC, okJob())).kind).toBe("on");
    const keysC = await deriveBoardKeys(secretC);
    // The cycle the flow itself runs after the create is the first poll.
    expect(server.gets.at(-1)).toEqual({
      ifNoneMatch: tag(server.board(keysC.boardId)!),
      status: 304,
    });
    await expectValidated(c, keysC.boardId);
    // join (another device joins board c)
    const d = bareRig({ server, altcha: okJob });
    expect((await d.engine.joinWithKit(secretC)).kind).toBe("joined");
    expect(server.gets.at(-1)).toEqual({
      ifNoneMatch: tag(server.board(keysC.boardId)!),
      status: 304,
    });
    await expectValidated(d, keysC.boardId);
  });

  test("after a rollback the validator comes from the last server envelope, not from maxSeenVer", async () => {
    const r = await rig();
    for (const t of ["one", "two", "three"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
    }
    expect((await state(r))!.maxSeenVer).toBe(4);
    const old = await sealBoard({
      doc: r.dev.port.doc(),
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: 2,
    });
    r.server.rollback(r.keys.boardId, old);
    r.server.failNext(1, "network", null, "PUT"); // the heal does not get through
    await r.engine.syncNow();
    expect((await state(r))!.lastServerVer).toBe(2);
    await r.engine.syncNow(); // the poll sends "2.<n>" (not "4") and is answered 304; the heal then goes out
    expect(r.server.gets.at(-1)).toEqual({ ifNoneMatch: tag(old), status: 304 });
  });

  test("a state record with a nonce but no stored document pulls without If-None-Match", async () => {
    const r = await rig();
    await r.engine.syncNow();
    const s = (await state(r))!;
    await r.dev.store.advanceState(r.keys.boardId, { ...s, lastServerDoc: null });
    // 304 can not be applied without a document, so the engine must not ask for it.
    const before = r.server.gets.length;
    await r.engine.syncNow();
    expect(r.server.gets.slice(before)).toEqual([{ ifNoneMatch: null, status: 200 }]);
  });

  test("a state record without lastServerNonce pulls without If-None-Match", async () => {
    const r = await rig();
    await r.engine.syncNow();
    const s = { ...(await state(r))! } as Partial<BoardState>;
    delete s.lastServerNonce; // a record that predates the field
    await r.dev.store.advanceState(r.keys.boardId, s as BoardState);
    await r.engine.syncNow();
    expect(r.server.gets.at(-1)).toEqual({ ifNoneMatch: null, status: 200 });
    await expectValidated(r, r.keys.boardId);
  });
});

describe("a server that replays an older board", () => {
  test("the device keeps its data, heals once, and says so once", async () => {
    const r = await rig();
    for (const t of ["one", "two", "three"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
    }
    expect((await state(r))!.maxSeenVer).toBe(4);
    const old = await sealBoard({
      doc: toDoc(boardOf([])),
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: 2,
    });
    r.server.rollback(r.keys.boardId, old);
    r.server.log.length = 0;
    await r.engine.syncNow();
    expect(r.server.log).toEqual([{ method: "GET" }, { method: "PUT", baseVer: 2 }]);
    expect(r.server.board(r.keys.boardId)!.ver).toBe(5);
    expect(titlesOf(await serverDoc(r))).toEqual(["one", "three", "two"]);
    expect(r.notices).toEqual([{ kind: "rollback" }]);
    await r.engine.syncNow();
    expect(r.notices).toHaveLength(1);
    expect(r.server.log.filter((l) => l.method === "PUT")).toHaveLength(1);
  });
});

describe("the device clock", () => {
  test("an hour off is corrected after one retry and stamps corrected times", async () => {
    const r = await rig();
    r.server.setSkew(3_600_000);
    r.dev.port.add("x");
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
    expect(Math.abs(r.dev.clock.offsetMs() + 3_600_000)).toBeLessThan(5_000);
    r.dev.port.add("y");
    const stamped = Date.parse(r.dev.port.doc().tasks.find((t) => t.title === "y")!.createdAt);
    expect(Math.abs(stamped - (Date.now() - 3_600_000))).toBeLessThan(5_000);
  });

  test("two days off pauses without a PUT, and start() recovers once the skew is gone", async () => {
    const r = await rig();
    r.dev.port.add("x");
    r.server.setSkew(2 * 86_400_000);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("clock");
    expect(r.puts()).toBe(0);
    r.server.setSkew(0);
    await r.engine.start();
    expect(kind(r)).toBe("synced");
    expect(r.puts()).toBe(1);
  });
});

describe("what the server holds", () => {
  test("an integrity failure pauses, leaves local data alone, and sends nothing", async () => {
    const r = await rig();
    r.dev.port.add("mine");
    const other = await deriveBoardKeys(await testSecret(5));
    const alien = await sealBoard({
      doc: toDoc(boardOf([])),
      dek: other.dek,
      boardId: r.keys.boardId,
      ver: 2,
    });
    r.server.rollback(r.keys.boardId, alien);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("integrity");
    expect(titlesOf(r.dev.port.doc())).toEqual(["mine"]);
    expect(r.puts()).toBe(0);
  });

  test("a newer schemaVersion pauses with update and never pushes, even after an edit", async () => {
    const r = await rig();
    const before = (await state(r))!;
    const newer = await sealBoard({
      doc: {
        schemaVersion: SCHEMA_VERSION + 1,
        projects: [],
        purged: [],
        tasks: [{ ...makeTask({ title: "dated" }), due: "2026-12-15" }],
      } as unknown as BoardDoc,
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: 2,
    });
    const docBefore = structuredClone(r.dev.port.doc());
    r.server.rollback(r.keys.boardId, newer);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("update");
    // Nothing of the newer document (a dated task) is merged into, or dropped from, the board.
    expect(r.dev.port.doc()).toEqual(docBefore);
    // Only maxSeenVer advances; ver, document and nonce stay together, from the old record.
    const kept = (await state(r))!;
    expect(kept.maxSeenVer).toBe(2);
    expect(kept.lastServerVer).toBe(before.lastServerVer);
    expect(kept.lastServerNonce).toBe(before.lastServerNonce);
    expect(kept.lastServerNonce).not.toBeNull();
    expect(kept.lastServerDoc).toEqual(before.lastServerDoc);
    r.dev.port.add("edit");
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("update");
    expect(r.puts()).toBe(0);
  });

  test("a stored v2 snapshot does not break the first cycle after the upgrade", async () => {
    const r = await rig();
    r.dev.port.add("kept");
    await r.engine.syncNow();
    const s = (await state(r))!;
    const v2 = {
      ...s.lastServerDoc!,
      schemaVersion: 2,
      tasks: s.lastServerDoc!.tasks.map(({ due: _due, ...t }) => t),
    } as unknown as BoardDoc;
    await r.dev.store.advanceState(r.keys.boardId, { ...s, lastServerDoc: v2 });
    const puts = r.puts();
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
    expect(r.puts()).toBe(puts + 1);
    expect((await serverDoc(r)).schemaVersion).toBe(SCHEMA_VERSION);
    expect(titlesOf(await serverDoc(r))).toEqual(["kept"]);
    await r.engine.syncNow();
    expect(r.puts()).toBe(puts + 1);
  });

  test("a board that fails the schema pauses unreadable", async () => {
    const r = await rig();
    const bad = await sealBoard({
      doc: { schemaVersion: 2, projects: "no" } as unknown as BoardDoc,
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: 2,
    });
    r.server.rollback(r.keys.boardId, bad);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("unreadable");
  });
});

describe("failures", () => {
  test("an unreadable response is offline, not gone, and the next cycle recovers", async () => {
    const r = await rig();
    r.dev.port.add("a");
    r.server.failNext(1, "html");
    await r.engine.syncNow();
    expect(kind(r)).toBe("offline");
    expect(r.timers.scheduled()).toEqual([5_000]); // the backoff alone: no poll beside it
    expect(await state(r)).not.toBeNull();
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
    expect(titlesOf(await serverDoc(r))).toEqual(["a"]);
  });

  test("429 and 503 keep the status Syncing and wait out Retry-After", async () => {
    for (const k of ["rate", "unavailable"] as const) {
      const r = await rig();
      r.dev.port.add("a");
      r.server.failNext(1, k, 30);
      await r.engine.syncNow();
      expect(r.statuses.some((s) => s.kind === "offline")).toBe(false);
      expect(kind(r)).toBe("syncing");
      expect(r.timers.scheduled()).toContain(30_000);
    }
  });

  test("Retry-After is waited out: no automatic request inside it, one after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const r = await rig();
      r.server.failNext(1, "rate", 120);
      r.dev.port.add("a");
      await r.engine.syncNow();
      expect(r.timers.scheduled()).toContain(120_000);
      r.seen.length = 0;
      r.dev.port.add("b");
      r.timers.fireAll(); // the debounce and the retry timer, long before 120 s
      r.engine.onVisible();
      r.engine.onOnline();
      r.engine.onStorage(KEYS.board);
      r.engine.onStorage(KEYS.pushHold);
      await new Promise((res) => setTimeout(res, 50));
      expect(r.seen).toEqual([]);
      vi.setSystemTime(Date.now() + 121_000);
      r.timers.fireAll();
      await vi.waitFor(() => expect(r.seen.length).toBeGreaterThan(0));
      await r.engine.syncNow();
      expect(titlesOf(await serverDoc(r))).toEqual(["a", "b"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a trigger that arrives during the retry cycle does not start a second request inside the new wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let release: () => void = () => {};
      let held: Promise<void> | null = null;
      const r = await rig({ before: () => held ?? undefined });
      r.server.failNext(2, "rate", 120);
      await r.engine.syncNow(); // first request: 429, wait 120 s
      vi.setSystemTime(Date.now() + 121_000);
      r.seen.length = 0;
      held = new Promise<void>((res) => (release = res));
      r.timers.fireAll(); // the retry timer: a cycle starts and waits in `before`
      await new Promise((res) => setTimeout(res, 20));
      r.engine.onVisible(); // arrives while that cycle is in flight: sets `again`
      held = null;
      release();
      await new Promise((res) => setTimeout(res, 100));
      expect(r.seen).toHaveLength(1); // the retry itself, not a second one
    } finally {
      vi.useRealTimers();
    }
  });

  test("Sync now pressed during a cycle still runs its extra cycle inside a wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let release: () => void = () => {};
      let held: Promise<void> | null = null;
      const r = await rig({ before: () => held ?? undefined });
      r.server.failNext(2, "rate", 120);
      await r.engine.syncNow();
      vi.setSystemTime(Date.now() + 121_000);
      r.seen.length = 0;
      held = new Promise<void>((res) => (release = res));
      r.timers.fireAll();
      await new Promise((res) => setTimeout(res, 20));
      const second = r.engine.syncNow();
      held = null;
      release();
      await second;
      expect(r.seen).toHaveLength(2); // the failed retry, then the user's extra cycle
      expect(kind(r)).toBe("synced");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a user's Sync now bypasses the wait", async () => {
    const r = await rig();
    r.server.failNext(1, "rate", 120);
    await r.engine.syncNow();
    r.seen.length = 0;
    await r.engine.syncNow();
    expect(r.seen.length).toBeGreaterThan(0);
    expect(kind(r)).toBe("synced");
  });

  test("a Retry-After above the cap is capped at 300 s", async () => {
    const r = await rig();
    r.server.failNext(1, "rate", 3600);
    await r.engine.syncNow();
    expect(r.timers.scheduled()).toContain(300_000);
  });

  test("offline for a while with several edits: one push when back online", async () => {
    const r = await rig();
    r.server.failNext(5, "network");
    for (const t of ["a", "b", "c"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
      expect(kind(r)).toBe("offline");
    }
    await r.engine.syncNow();
    await r.engine.syncNow();
    expect(r.puts()).toBe(0);
    r.engine.onOnline();
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
    expect(r.puts()).toBe(1);
    expect(titlesOf(await serverDoc(r))).toEqual(["a", "b", "c"]);
  });

  test("the board disappearing pauses gone and nothing re-creates it", async () => {
    const r = await rig();
    r.server.drop(r.keys.boardId);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("gone");
    r.dev.port.add("x");
    await r.engine.syncNow();
    expect(r.server.board(r.keys.boardId)).toBeUndefined();
    expect(r.puts()).toBe(0);
  });

  test("a 400 invalid on a PUT is confirmed with a GET: gone when the board is gone, else error", async () => {
    // The failing PUT itself: a request wrapper that answers 400 to every PUT.
    for (const drop of [true, false]) {
      const server = createFakeServer();
      const dev = newDevice();
      const secret = await testSecret(0);
      const { keys } = await seedDevice(dev, server, secret, { create: true });
      const engine = createEngine({
        store: dev.store,
        kv: dev.kv,
        clock: dev.clock,
        port: dev.port,
        lock: dev.lock,
        transport: (k) =>
          createBoardTransport({
            clock: dev.clock,
            keys: k,
            request: async (method, path, init) => {
              if (method === "PUT") {
                if (drop) server.drop(keys.boardId);
                throw new ApiError(400, "invalid", { code: "invalid", message: "x" });
              }
              return server.request(method, path, init);
            },
          }),
        altcha: () => {
          throw new Error("unused");
        },
        notify: () => {},
        isVisible: () => true,
        timers: fakeTimers(),
      });
      dev.port.add("x");
      await engine.syncNow();
      const s = engine.status();
      expect(s).toEqual({ kind: "paused", reason: drop ? "gone" : "error" });
    }
  });

  test("too large pauses and a smaller board syncs on the next change; read-only makes no request", async () => {
    const huge = (): BoardDoc => ({
      ...toDoc(boardOf([])),
      tasks: [1, 2, 3].map((i) =>
        makeTask({ id: `00000000-0000-4000-8000-00000000000${i}`, body: "x".repeat(250_000) }),
      ),
    });
    let big = true;
    const r = await rig({
      port: (dev) => ({ ...dev.port, doc: () => (big ? huge() : dev.port.doc()) }),
    });
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("too-large");
    big = false;
    r.dev.port.add("small");
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");

    const ro = await rig({ port: (dev) => ({ ...dev.port, writable: () => false }) });
    await ro.engine.syncNow();
    expect(pausedReason(ro)).toBe("readonly");
    expect(ro.seen).toEqual([]);
  });
});

describe("a merge the store refuses", () => {
  async function twoDevices(kv: ReturnType<typeof memoryKV>) {
    const server = createFakeServer();
    const a = await rig({ server, dev: newDevice(undefined, { kv }) });
    const b = attach(newDevice(), server, a.keys);
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    b.dev.port.add("remote");
    await b.engine.syncNow();
    return { server, a, b };
  }

  test("a full store does not hide the remote board behind a 304", async () => {
    let full = false;
    const kv = memoryKV((op, key) =>
      full && op === "set" && key === KEYS.board
        ? new DOMException("q", "QuotaExceededError")
        : null,
    );
    const { a } = await twoDevices(kv);
    full = true;
    await a.engine.syncNow();
    expect(pausedReason(a)).toBe("storage-full");
    expect((await state(a))!.lastServerVer).toBe(1);
    full = false;
    a.seen.length = 0;
    await a.engine.syncNow();
    expect(a.seen[0]).toEqual({ method: "GET", status: 200 });
    expect(titlesOf(a.dev.port.doc())).toEqual(["remote"]);
    expect(kind(a)).toBe("synced");
  });

  test("a blocked store pauses blocked", async () => {
    let blocked = false;
    const kv = memoryKV((op, key) =>
      blocked && op === "set" && key === KEYS.board
        ? new DOMException("no", "SecurityError")
        : null,
    );
    const { a } = await twoDevices(kv);
    blocked = true;
    await a.engine.syncNow();
    expect(pausedReason(a)).toBe("blocked");
  });

  test("two lost races end the cycle Syncing with a new cycle in 2 s, and the next one succeeds", async () => {
    let racing = false;
    let n = 0;
    const base = memoryKV();
    const kv: KV & { dump(): Record<string, string> } = {
      ...base,
      get(k) {
        if (racing && k === KEYS.board) {
          base.set(
            KEYS.board,
            JSON.stringify(
              toDoc(
                boardOf([
                  makeTask({
                    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
                    title: `race${n}`,
                  }),
                ]),
              ),
            ),
          );
        }
        return base.get(k);
      },
    };
    const { a } = await twoDevices(kv as ReturnType<typeof memoryKV>);
    racing = true;
    await a.engine.syncNow();
    expect(kind(a)).toBe("syncing");
    expect(a.timers.scheduled()).toContain(2_000);
    racing = false;
    await a.engine.syncNow();
    expect(kind(a)).toBe("synced");
    expect(a.dev.port.doc().tasks.map((t) => t.title)).toContain("remote");
  });
});

describe("the import hold", () => {
  test("no PUT while the hold is in the future; clearing it pushes", async () => {
    const r = await rig();
    r.dev.port.add("imported");
    setHold(r.dev.kv, Date.now() + 12_000);
    await r.engine.syncNow();
    await r.engine.syncNow();
    expect(r.puts()).toBe(0);
    expect(r.timers.scheduled().some((ms) => ms > 0 && ms <= 12_100)).toBe(true);
    clearHold(r.dev.kv);
    r.engine.onStorage(KEYS.pushHold);
    await r.engine.syncNow();
    expect(r.puts()).toBe(1);
  });
});

describe("an import undone inside its hold", () => {
  test("never reaches the server, even after the hold is cleared", async () => {
    const r = await rig();
    const before = r.dev.kv.get(KEYS.board);
    r.dev.port.add("imported");
    setHold(r.dev.kv, Date.now() + 12_000);
    await r.engine.syncNow();
    // Undo: the board text goes back and the hold is cleared.
    if (before === null) r.dev.kv.remove(KEYS.board);
    else r.dev.kv.set(KEYS.board, before);
    clearHold(r.dev.kv);
    r.engine.onStorage(KEYS.pushHold);
    await r.engine.syncNow();
    expect(r.puts()).toBe(0);
    expect(titlesOf(await serverDoc(r))).toEqual([]);
  });
});

describe("m9 and m3: a vanished row and a far-off hold", () => {
  test("a 404 on an update PUT is confirmed with a GET and ends as gone, not error", async () => {
    const r = await rig();
    r.dev.port.add("x");
    r.server.vanishOnNextUpdate();
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("gone");
  });

  test("a stored hold far in the future does not block pushes", async () => {
    const r = await rig();
    r.dev.port.add("x");
    setHold(r.dev.kv, Date.now() + 1e12);
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
    expect(r.puts()).toBe(1);
  });
});

describe("m12 and m13: gaps the first review found", () => {
  test("a rollback to the very document the device holds still heals the server", async () => {
    const r = await rig();
    for (const t of ["a", "b"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
    }
    const restored = await sealBoard({
      doc: r.dev.port.doc(),
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: 1,
    });
    r.server.rollback(r.keys.boardId, restored);
    r.server.log.length = 0;
    await r.engine.syncNow();
    expect(r.server.log).toEqual([{ method: "GET" }, { method: "PUT", baseVer: 1 }]);
    expect(r.server.board(r.keys.boardId)!.ver).toBe(4);
  });

  test("the rollback notice is said once per page load, however often the server rolls back", async () => {
    const r = await rig();
    for (const t of ["a", "b", "c"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
    }
    const old = (ver: number) =>
      sealBoard({ doc: toDoc(boardOf([])), dek: r.keys.dek, boardId: r.keys.boardId, ver });
    r.server.rollback(r.keys.boardId, await old(1));
    await r.engine.syncNow();
    r.dev.port.add("d");
    await r.engine.syncNow();
    r.server.rollback(r.keys.boardId, await old(2));
    await r.engine.syncNow();
    expect(r.notices).toEqual([{ kind: "rollback" }]);
  });

  test("five conflicts in a cycle are retried; the sixth ends it Syncing with a new cycle in 2 s", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const b = attach(newDevice(), server, a.keys);
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    let n = 0;
    const racing = attach(a.dev, server, a.keys, {
      before: async (m) => {
        if (m !== "PUT") return;
        b.dev.port.add(`b${n++}`);
        await b.engine.syncNow();
      },
    });
    a.dev.port.add("mine");
    await racing.engine.syncNow();
    expect(racing.seen.filter((s) => s.method === "PUT").map((s) => s.status)).toEqual([
      409, 409, 409, 409, 409, 409,
    ]);
    expect(kind(racing)).toBe("syncing");
    expect(racing.timers.scheduled()).toContain(2_000);
  });

  test("the backoff doubles from 5 s and stops at 60 s", async () => {
    const r = await rig();
    r.server.failNext(8, "network");
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      await r.engine.syncNow();
      delays.push(Math.max(...r.timers.scheduled()));
    }
    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
  });

  test("the pushHoldUntil storage event alone starts the push once the hold is gone", async () => {
    const r = await rig();
    r.dev.port.add("imported");
    setHold(r.dev.kv, Date.now() + 12_000);
    await r.engine.syncNow();
    expect(r.puts()).toBe(0);
    clearHold(r.dev.kv);
    r.engine.onStorage(KEYS.pushHold);
    await vi.waitFor(() => expect(r.puts()).toBe(1));
  });

  test("an automatic cycle pauses clock without a request when the clock is known to be off", async () => {
    const r = await rig();
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
    r.dev.clock.learn(new Date(Date.now() + 2 * 86_400_000).toUTCString());
    expect(r.dev.clock.disagrees()).toBe(true);
    r.seen.length = 0;
    r.engine.onOnline();
    await new Promise((res) => setTimeout(res, 50));
    expect(pausedReason(r)).toBe("clock");
    expect(r.seen).toEqual([]);
  });

  test("a resume re-reads the record under the lock: a sibling that finished it is not repeated", async () => {
    const server = createFakeServer();
    const dev = newDevice();
    const keys = await deriveBoardKeys(await testSecret(0));
    await dev.store.saveKeys({
      boardId: keys.boardId,
      publicKey: keys.publicKey,
      dek: keys.dek,
      signKey: keys.signKey,
    });
    await dev.store.savePending({ kind: "create", boardId: keys.boardId });
    writeMarker(dev.kv, { v: 1, boardId: keys.boardId, state: "on" });
    const first = attach(dev, server, keys, { altcha: okJob });
    await first.engine.start();
    expect(await dev.store.loadPending()).toBeNull();
    // The second tab read the record before the first finished it.
    let stale = true;
    const tab = newDevice(dev);
    const store = {
      ...dev.store,
      loadPending: async () =>
        stale
          ? ((stale = false), { kind: "create", boardId: keys.boardId } as const)
          : dev.store.loadPending(),
    };
    const second = attach({ ...tab, store }, server, keys, { altcha: okJob });
    await second.engine.start();
    expect(server.log.filter((l) => l.method === "PUT" && l.baseVer === 0)).toHaveLength(1);
    expect(kind(second)).toBe("synced");
  });
});

describe("closure round: not-before, arming, If-None-Match, contract breach", () => {
  test("N17: the wait ends with the next good cycle, so later edits go out at once", async () => {
    const r = await rig();
    r.server.failNext(1, "rate", 120);
    await r.engine.syncNow(); // asked to wait
    await r.engine.syncNow(); // the user's Sync now succeeds
    expect(kind(r)).toBe("synced");
    r.dev.port.add("later");
    r.engine.onVisible();
    await vi.waitFor(() => expect(r.puts()).toBe(1));
  });

  test("N1: after the clock jumps back, the wait an automatic trigger honours is at most 300 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const r = await rig();
      r.server.failNext(1, "rate", 300);
      await r.engine.syncNow();
      r.dev.port.add("x");
      vi.setSystemTime(Date.now() - 60 * 86_400_000);
      r.seen.length = 0;
      r.engine.onVisible();
      await vi.waitFor(() => expect(r.puts()).toBe(1));
      expect(Math.max(...r.timers.scheduled(), 0)).toBeLessThanOrEqual(300_000);
    } finally {
      vi.useRealTimers();
    }
  });

  test("N19: start, turn on, start, start leaves one change listener and one push per edit", async () => {
    let listeners = 0;
    const r = bareRig({
      altcha: okJob,
      port: (dev) => ({
        ...dev.port,
        onChange(cb) {
          listeners++;
          const off = dev.port.onChange(cb);
          return () => {
            listeners--;
            off();
          };
        },
      }),
    });
    await r.engine.start();
    await r.engine.turnOn(await testSecret(0), okJob());
    await r.engine.start();
    await r.engine.start();
    expect(listeners).toBe(1);
    r.dev.port.add("one");
    r.timers.fireAll();
    await vi.waitFor(() => expect(r.puts()).toBe(2)); // the create, then the edit
    await new Promise((res) => setTimeout(res, 50));
    expect(r.puts()).toBe(2);
  });

  test("M10: later pulls send the last server version, not the highest seen", async () => {
    const r = await rig();
    for (const t of ["a", "b", "c"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
    }
    const old = await sealBoard({
      doc: r.dev.port.doc(),
      dek: r.keys.dek,
      boardId: r.keys.boardId,
      ver: 2,
    });
    r.server.rollback(r.keys.boardId, old);
    r.server.failNext(1, "network", null, "PUT"); // the heal does not get through
    await r.engine.syncNow();
    expect((await state(r))!.lastServerVer).toBe(2);
    expect((await state(r))!.maxSeenVer).toBe(4);
    r.seen.length = 0;
    await r.engine.syncNow();
    expect(r.seen[0]).toEqual({ method: "GET", status: 304 });
  });

  test("an update 409 that carries no board breaks the contract and pauses error", async () => {
    const server = createFakeServer();
    const dev = newDevice();
    const { keys } = await seedDevice(dev, server, await testSecret(0), { create: true });
    const engine = createEngine({
      store: dev.store,
      kv: dev.kv,
      clock: dev.clock,
      port: dev.port,
      lock: dev.lock,
      transport: (k) =>
        createBoardTransport({
          clock: dev.clock,
          keys: k,
          request: async (method, path, init) => {
            if (method === "PUT")
              throw new ApiError(409, "conflict", { code: "conflict", message: "x" });
            return server.request(method, path, init);
          },
        }),
      altcha: () => {
        throw new Error("unused");
      },
      notify: () => {},
      isVisible: () => true,
      timers: fakeTimers(),
    });
    dev.port.add("x");
    await engine.syncNow();
    expect(engine.status()).toEqual({ kind: "paused", reason: "error" });
    void keys;
  });
});

describe("a sticky pause", () => {
  test("automatic triggers send nothing; start() runs again", async () => {
    const r = await rig();
    r.server.drop(r.keys.boardId);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("gone");
    await r.engine.start();
    r.seen.length = 0;
    r.timers.fireAll();
    r.dev.port.add("edit");
    r.timers.fireAll();
    r.engine.onVisible();
    r.engine.onOnline();
    r.engine.onStorage(KEYS.pushHold);
    await new Promise((res) => setTimeout(res, 50));
    expect(r.seen).toEqual([]);
    expect(pausedReason(r)).toBe("gone");
  });

  test("a non-sticky pause (storage full) re-runs on the next change", async () => {
    let full = true;
    const kv = memoryKV((op, key) =>
      full && op === "set" && key === KEYS.board
        ? new DOMException("q", "QuotaExceededError")
        : null,
    );
    const server = createFakeServer();
    const a = await rig({ server, dev: newDevice(undefined, { kv }) });
    const b = attach(newDevice(), server, a.keys);
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    b.dev.port.add("remote");
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect(pausedReason(a)).toBe("storage-full");
    full = false;
    await a.engine.start();
    expect(kind(a)).toBe("synced");
  });

  test("an automatic cycle pauses clock without network when the clock disagrees", async () => {
    const r = await rig();
    r.server.setSkew(2 * 86_400_000);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("clock");
    r.seen.length = 0;
    r.engine.onOnline();
    await new Promise((res) => setTimeout(res, 50));
    expect(r.seen).toEqual([]);
  });
});

describe("a clock pause", () => {
  test("is sticky: once the clock is right again, only a user action resumes sync", async () => {
    const r = await rig();
    r.server.setSkew(2 * 86_400_000);
    await r.engine.syncNow();
    expect(pausedReason(r)).toBe("clock");
    // The clock is corrected, yet nothing the engine does on its own resumes.
    r.server.setSkew(0);
    r.dev.clock.learn(new Date(Date.now()).toUTCString());
    expect(r.dev.clock.disagrees()).toBe(false);
    r.timers.fireAll();
    expect(r.timers.scheduled()).toEqual([]); // a sticky pause arms no poll, fast or slow
    r.seen.length = 0;
    r.engine.onOnline();
    r.dev.port.add("edited while paused");
    r.timers.fireAll();
    await new Promise((res) => setTimeout(res, 50));
    expect(r.seen).toEqual([]);
    expect(pausedReason(r)).toBe("clock");
    await r.engine.syncNow();
    expect(kind(r)).toBe("synced");
  });
});

describe("a device that turns sync on without a page reload", () => {
  test("edits after turn on are pushed: the change listener and the poll are armed by the flow", async () => {
    const r = bareRig({ altcha: okJob });
    expect(await r.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "on" });
    expect(r.timers.scheduled()).toContain(POLL_MS);
    r.dev.port.add("after turn on");
    expect(r.timers.scheduled()).toContain(2_000);
    r.timers.fireAll();
    await vi.waitFor(() => expect(r.puts()).toBe(2)); // the create, then the edit
  });
});

describe("another board in the marker", () => {
  test("prune:sync pointing at another board restarts the engine on it", async () => {
    const r = await rig();
    await r.engine.start();
    const second = await seedDevice(r.dev, r.server, await testSecret(7), { create: true });
    r.seen.length = 0;
    r.engine.onStorage(KEYS.sync);
    await vi.waitFor(() => expect(r.seen.length).toBeGreaterThan(0));
    await r.engine.syncNow();
    expect((await r.dev.store.loadState(second.keys.boardId))!.lastServerVer).toBe(1);
    expect(kind(r)).toBe("synced");
  });
});

describe("pending records and flows", () => {
  test("a pending record skips the cycle and tries the flow lock once", async () => {
    const r = await rig();
    await r.dev.store.savePending({ kind: "create", boardId: r.keys.boardId });
    const tryRun = vi.spyOn(r.dev.lock, "tryRun");
    r.dev.port.add("a");
    await r.engine.syncNow();
    expect(tryRun).toHaveBeenCalledTimes(1);
    // The resume found the board, adopted it and cleared the record; the cycle went on.
    expect(await r.dev.store.loadPending()).toBeNull();
  });

  test("when a sibling holds the lock no request is made", async () => {
    const r = await rig();
    await r.dev.store.savePending({ kind: "create", boardId: r.keys.boardId });
    let release!: () => void;
    const held = r.dev.lock.run(() => new Promise<void>((res) => (release = res)));
    await r.engine.syncNow();
    expect(r.seen).toEqual([]);
    expect(kind(r)).toBe("syncing");
    release();
    await held;
  });
});

describe("two tabs", () => {
  test("both converge, and maxSeenVer never decreases", async () => {
    const server = createFakeServer();
    const dev = newDevice(undefined, {});
    const seen: number[] = [];
    const store: SyncStore = {
      ...dev.store,
      advanceState: async (id, next) => {
        const out = await dev.store.advanceState(id, next);
        seen.push(out.maxSeenVer);
        return out;
      },
    };
    const tabA = { ...dev, store };
    const a = await rig({ server, dev: tabA });
    const tabB = newDevice(tabA);
    const b = attach({ ...tabB, store }, server, a.keys);
    a.dev.port.add("from a");
    b.dev.port.add("from b");
    await Promise.all([a.engine.syncNow(), b.engine.syncNow()]);
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(titlesOf(await serverDoc(a))).toEqual(["from a", "from b"]);
    expect(titlesOf(a.dev.port.doc())).toEqual(["from a", "from b"]);
    expect(titlesOf(b.dev.port.doc())).toEqual(["from a", "from b"]);
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
  });
});

describe("storage events and timers", () => {
  test("a board change schedules a debounced cycle; unrelated keys do nothing", async () => {
    const r = await rig();
    r.engine.onStorage(KEYS.probe);
    r.engine.onStorage("prune:prefs");
    expect(r.timers.scheduled()).toEqual([]);
    r.engine.onStorage(KEYS.board);
    expect(r.timers.scheduled()).toEqual([2_000]);
  });

  test("a local change schedules the push 2 s later", async () => {
    const r = await rig();
    await r.engine.start();
    r.timers.fireAll();
    r.dev.port.add("a");
    expect(r.timers.scheduled()).toContain(2_000);
  });

  test("start() arms the 5 s poll while visible", async () => {
    const r = await rig();
    await r.engine.start();
    expect(r.timers.scheduled()).toContain(POLL_MS);
  });

  test("the poll is not armed while the page is hidden", async () => {
    let visible = false;
    const r = await rig({ visible: () => visible });
    await r.engine.start();
    await new Promise((res) => setTimeout(res, 50));
    expect(r.timers.scheduled()).not.toContain(POLL_MS);
    visible = true;
    await r.engine.start();
    expect(r.timers.scheduled()).toContain(POLL_MS);
  });

  test("a paused tab keeps the slow poll: an oversized board is not retried every 5 s", async () => {
    const huge = (): BoardDoc =>
      toDoc(
        boardOf(
          [1, 2, 3].map((i) =>
            makeTask({ id: `00000000-0000-4000-8000-00000000000${i}`, body: "x".repeat(250_000) }),
          ),
        ),
      );
    const r = await rig({ port: (dev) => ({ ...dev.port, doc: huge }) });
    await r.engine.start();
    expect(pausedReason(r)).toBe("too-large");
    expect(r.timers.scheduled()).toEqual([PAUSED_POLL_MS]);
  });

  test("a wait the server asked for is not replaced by the poll", async () => {
    const r = await rig();
    r.dev.port.add("a");
    r.server.failNext(1, "unavailable", 30);
    await r.engine.start();
    expect(kind(r)).toBe("syncing");
    expect(r.timers.scheduled()).toEqual([30_000]);
  });

  test("a failed cycle backs off: the poll does not shorten the wait", async () => {
    const r = await rig();
    r.server.failNext(2, "network");
    await r.engine.start();
    await r.engine.syncNow();
    expect(kind(r)).toBe("offline");
    expect(r.timers.scheduled()).toEqual([10_000]);
  });

  test("removing the marker in another tab turns this engine off", async () => {
    const r = await rig();
    await r.engine.start();
    clearMarker(r.dev.kv);
    r.engine.onStorage(KEYS.sync);
    expect(kind(r)).toBe("off");
    r.engine.onStorage(null);
    expect(kind(r)).toBe("off");
  });

  test("a marker without keys is stopped and makes no request", async () => {
    const r = await rig();
    await r.dev.store.deleteBoard(r.keys.boardId);
    await r.engine.syncNow();
    expect(kind(r)).toBe("stopped");
    expect(r.seen).toEqual([]);
    expect(readMarker(r.dev.kv)).not.toBeNull();
  });
});

/** Timers shorter than the poll: the lock retry (1 s) and the race retry (2 s). */
const RETRY_ONLY = POLL_MS - 1;

describe("a tab that waits on another tab's flow", () => {
  /** Tab A turns sync on and its create PUT stays open until `release()`. */
  async function aTurnsOn() {
    const server = createFakeServer();
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const a = bareRig({ server, before: (m) => (m === "PUT" ? gate : undefined) });
    const b = attachBare(newDevice(a.dev), server);
    const turn = a.engine.turnOn(await testSecret(1), okJob());
    await vi.waitFor(() => expect(readMarker(a.dev.kv)).not.toBeNull());
    return { server, a, b, turn, release };
  }
  const bKind = (b: { engine: { status(): { kind: string } } }) => b.engine.status().kind;
  /** Only a retry sooner than the poll counts as prompt: the poll itself is never fired. */
  const fireUntil = (b: { timers: { fireAll(m?: number): number } }, check: () => void) =>
    vi.waitFor(() => {
      b.timers.fireAll(RETRY_ONLY);
      check();
    });
  const creates = (s: ReturnType<typeof createFakeServer>) =>
    s.log.filter((l) => l.method === "PUT" && l.baseVer === 0).length;

  test("a tab open before another tab turned sync on becomes Synced, with one board", async () => {
    const { server, a, b, turn, release } = await aTurnsOn();
    await b.engine.start();
    expect(bKind(b)).toBe("syncing");
    release();
    expect(await turn).toEqual({ kind: "on" });
    await fireUntil(b, () => expect(bKind(b)).toBe("synced"));
    expect(creates(server)).toBe(1);
    expect(a.puts()).toBe(1);
  });

  test("a tab that loses the lock at start-up catches up when the holder ends", async () => {
    const r = await rig();
    await r.dev.store.savePending({ kind: "create", boardId: r.keys.boardId });
    let release!: () => void;
    const held = r.dev.lock.run(() => new Promise<void>((res) => (release = res)));
    await r.engine.start();
    expect(r.seen).toEqual([]);
    expect(kind(r)).toBe("syncing");
    release();
    await held;
    await fireUntil(r, () => expect(kind(r)).toBe("synced"));
    expect(await r.dev.store.loadPending()).toBeNull();
  });

  test("while the lock is held it tries at most once a second and never spins", async () => {
    const { b, turn, release } = await aTurnsOn();
    const tryRun = vi.spyOn(b.dev.lock, "tryRun");
    await b.engine.start();
    for (let i = 0; i < 5; i++) {
      // Exactly one timer is waiting, it is at least a second away, and an attempt is one call.
      const waiting = b.timers.scheduled(RETRY_ONLY);
      expect(waiting).toHaveLength(1);
      expect(waiting[0]).toBeGreaterThanOrEqual(1_000);
      const before = tryRun.mock.calls.length;
      b.timers.fireAll(RETRY_ONLY);
      await vi.waitFor(() => expect(tryRun.mock.calls.length).toBe(before + 1));
      await vi.waitFor(() => expect(b.timers.scheduled(RETRY_ONLY)).toHaveLength(1));
    }
    release();
    await turn;
  });

  test("stopping the engine ends the retries", async () => {
    const { b, turn, release } = await aTurnsOn();
    await b.engine.start();
    expect(b.timers.scheduled(RETRY_ONLY)).toHaveLength(1);
    b.engine.stop();
    expect(b.timers.scheduled(RETRY_ONLY)).toEqual([]);
    release();
    await turn;
    expect(b.timers.fireAll(RETRY_ONLY)).toBe(0);
    expect(bKind(b)).toBe("off");
  });

  test("a cycle that ends after stop() schedules nothing", async () => {
    const { b, turn, release } = await aTurnsOn();
    await b.engine.start();
    const again = b.engine.syncNow();
    b.engine.stop();
    await again;
    expect(b.timers.scheduled(RETRY_ONLY)).toEqual([]);
    release();
    await turn;
  });

  test("turning sync off in the other tab ends the retries", async () => {
    const { b, turn, release } = await aTurnsOn();
    await b.engine.start();
    expect(b.timers.scheduled(RETRY_ONLY)).toHaveLength(1);
    clearMarker(b.dev.kv);
    b.engine.onStorage(KEYS.sync);
    expect(b.timers.scheduled(RETRY_ONLY)).toEqual([]);
    expect(bKind(b)).toBe("off");
    release();
    await turn;
  });

  test("the retry that finds sync off ends instead of arming another", async () => {
    const { b, turn, release } = await aTurnsOn();
    await b.engine.start();
    clearMarker(b.dev.kv); // no storage event reached this tab
    release();
    await turn;
    b.timers.fireAll(RETRY_ONLY);
    await vi.waitFor(() => expect(bKind(b)).toBe("off"));
    expect(b.timers.scheduled(RETRY_ONLY)).toEqual([]);
  });
});
