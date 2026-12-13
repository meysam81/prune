import { describe, expect, test } from "vitest";
import { KEYS } from "../../board/lib/kv";
import { SCHEMA_VERSION, toDoc, type BoardDoc } from "../../board/lib/model";
import { boardOf, makeTask, memoryKV } from "../../board/lib/test-fixtures";
import { ApiError } from "../../lib/api";
import type { AltchaJob } from "../altcha/client";
import { AltchaError } from "../altcha/solve";
import { signSeedOf, deriveBoardKeys } from "../crypto/keys";
import { sealBoard } from "../crypto/envelope";
import { seeded } from "../crypto/test-helpers";
import { readMarker, writeMarker } from "../marker";
import { memoryStore } from "../store/memory";
import { createFakeServer, type FakeServer } from "./fake-api";
import { openRemote } from "./open";
import { SLOW_POLL_MS } from "./engine";
import { attachBare, bareRig, okJob, rig, type BareRig, type Rig } from "./rig";
import { createBoardTransport } from "./transport";
import { newDevice, seedDevice, testSecret, type Device } from "./test-support";
import type { CreateRefusal } from "./types";

let jobs = 0;
const failingJob = (err: unknown): AltchaJob => ({
  result: () => Promise.reject(err),
  renew: () => Promise.reject(err),
  cancel() {},
});
const gated = () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const job: AltchaJob = {
    result: () => gate.then(() => `payload-${++jobs}`),
    renew: okJob().renew,
    cancel() {},
  };
  return { job, open };
};

const keysOf = async (n: number) => deriveBoardKeys(await testSecret(n));
const titlesOf = (doc: BoardDoc) => doc.tasks.map((t) => t.title).sort();
const status = (r: BareRig) => r.engine.status();
const huge = (): BoardDoc => ({
  ...toDoc(boardOf([])),
  tasks: [1, 2, 3].map((i) =>
    makeTask({ id: `00000000-0000-4000-8000-00000000000${i}`, body: "x".repeat(250_000) }),
  ),
});
const hugePort = (dev: Device) => ({ ...dev.port, doc: huge });

async function serverTitles(server: FakeServer, n: number, secretN = n): Promise<string[]> {
  const keys = await keysOf(secretN);
  const env = server.board(keys.boardId);
  if (!env) throw new Error("no board");
  const out = await openRemote(env, keys);
  if (!out.ok) throw new Error("unreadable");
  return titlesOf(out.doc);
}

/** What a tab that died after writing keys, the record and the marker leaves behind. */
async function strandedCreate(dev: Device, secretN: number) {
  const keys = await keysOf(secretN);
  await dev.store.saveKeys({
    boardId: keys.boardId,
    publicKey: keys.publicKey,
    dek: keys.dek,
    signKey: keys.signKey,
  });
  await dev.store.savePending({ kind: "create", boardId: keys.boardId });
  writeMarker(dev.kv, { v: 1, boardId: keys.boardId, state: "on" });
  return keys;
}

describe("turn on", () => {
  test("creates ver 1, stores the state, clears the record, remembers the notice date", async () => {
    const r = bareRig({ altcha: okJob });
    r.dev.port.add("mine");
    const secret = await testSecret(0);
    expect(await r.engine.turnOn(secret, okJob())).toEqual({ kind: "on" });
    const keys = await keysOf(0);
    expect(r.server.board(keys.boardId)!.ver).toBe(1);
    expect((await r.dev.store.loadState(keys.boardId))!.lastServerVer).toBe(1);
    expect(await r.dev.store.loadPending()).toBeNull();
    expect(readMarker(r.dev.kv)!.boardId).toBe(keys.boardId);
    expect(r.dev.kv.get(KEYS.noticeSeen)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(status(r)).toEqual({ kind: "synced" });
    expect(await serverTitles(r.server, 0)).toEqual(["mine"]);
  });

  test("a board over 512 KiB is tooLarge and nothing is stored", async () => {
    const r = bareRig({ port: hugePort });
    expect(await r.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "tooLarge" });
    const keys = await keysOf(0);
    expect(await r.dev.store.loadKeys(keys.boardId)).toBeNull();
    expect(await r.dev.store.loadPending()).toBeNull();
    expect(readMarker(r.dev.kv)).toBeNull();
  });

  test("a cycle is skipped while this tab runs the flow", async () => {
    const r = bareRig({ altcha: okJob });
    const g = gated();
    const flow = r.engine.turnOn(await testSecret(0), g.job);
    await new Promise((res) => setTimeout(res, 0));
    await r.engine.syncNow();
    expect(r.seen).toEqual([]);
    g.open();
    expect(await flow).toEqual({ kind: "on" });
  });
});

describe("an interrupted create is finished on the next start", () => {
  test("every I/O point of turn on: nothing half-made, or exactly one working board", async () => {
    // Counts store writes, marker and notice writes, and each request before and after it lands.
    async function attempt(crashAt: number | null) {
      let points = 0;
      let armed = true;
      const hit = () => {
        points++;
        if (armed && points === crashAt) throw new Error("crash");
      };
      const kv = memoryKV((op, key) => {
        if (armed && op === "set" && key === KEYS.sync) hit();
        return null;
      });
      const dev = newDevice(undefined, {
        kv,
        store: memoryStore({ beforeWrite: () => armed && hit() }),
      });
      const server = createFakeServer();
      const r = attachBare(dev, server, {
        before: (m) => void (armed && m !== "GET" && hit()),
        after: (m) => void (armed && m !== "GET" && hit()),
        altcha: okJob,
      });
      dev.port.add("mine");
      const run = r.engine.turnOn(await testSecret(0), okJob());
      if (crashAt === null) await run;
      else await expect(run).rejects.toThrow("crash");
      armed = false;
      return { points, dev, server };
    }
    const total = (await attempt(null)).points;
    expect(total).toBeGreaterThanOrEqual(7);
    const keys = await keysOf(0);
    for (let k = 1; k <= total; k++) {
      const { dev, server } = await attempt(k);
      const hadPending = (await dev.store.loadPending()) !== null;
      const fresh = attachBare(dev, server, { altcha: okJob });
      await fresh.engine.start();
      const label = `crash at ${k}`;
      expect(await dev.store.loadPending(), label).toBeNull();
      if (readMarker(dev.kv)) {
        expect(server.board(keys.boardId), label).toBeDefined();
        expect(await dev.store.loadKeys(keys.boardId), label).not.toBeNull();
        expect(await dev.store.loadState(keys.boardId), label).not.toBeNull();
        expect(status(fresh), label).toEqual({ kind: "synced" });
      } else {
        // Nothing could resume: the record was never written, so nothing reached the server.
        expect(hadPending, label).toBe(false);
        expect(server.board(keys.boardId), label).toBeUndefined();
        expect(status(fresh), label).toEqual({ kind: "off" });
      }
    }
  });

  test("two tabs resuming one create: exactly one runs it and neither deletes anything", async () => {
    const server = createFakeServer();
    const dev = newDevice();
    const keys = await strandedCreate(dev, 0);
    const a = attachBare(dev, server, { altcha: okJob });
    const b = attachBare(newDevice(dev), server, { altcha: okJob });
    await Promise.all([a.engine.start(), b.engine.start()]);
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(server.log.filter((l) => l.method === "PUT" && l.baseVer === 0)).toHaveLength(1);
    expect(server.board(keys.boardId)!.ver).toBe(1);
    expect(await dev.store.loadKeys(keys.boardId)).not.toBeNull();
    expect(await dev.store.loadPending()).toBeNull();
    expect(readMarker(dev.kv)!.boardId).toBe(keys.boardId);
    expect(status(a)).toEqual({ kind: "synced" });
    expect(status(b)).toEqual({ kind: "synced" });
  });

  test("a create whose first attempt landed is adopted through the 409", async () => {
    for (const omit of [false, true]) {
      let first = true;
      const server = createFakeServer();
      const r = bareRig({
        server,
        altcha: okJob,
        after: (m) => {
          if (m === "PUT" && first) {
            first = false;
            throw new ApiError(0, "network");
          }
        },
      });
      r.dev.port.add("mine");
      expect(await r.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "offline" });
      expect(await r.dev.store.loadPending()).not.toBeNull();
      server.omitConflictBoard(omit);
      await r.engine.start();
      expect(await r.dev.store.loadPending()).toBeNull();
      expect(status(r)).toEqual({ kind: "synced" });
      expect(await serverTitles(server, 0)).toEqual(["mine"]);
    }
  });
});

describe("turn on against an existing board", () => {
  test("the same kit on a second device adopts the board and pushes its own tasks", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    a.dev.port.add("from a");
    await a.engine.syncNow();
    const b = bareRig({ server, altcha: okJob });
    b.dev.port.add("from b");
    expect(await b.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "on" });
    expect(titlesOf(b.dev.port.doc())).toEqual(["from a", "from b"]);
    expect(await serverTitles(server, 0)).toEqual(["from a", "from b"]);
  });

  test("a board this key cannot open is problem integrity; keys and marker stay", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const other = await keysOf(9);
    server.rollback(
      a.keys.boardId,
      await sealBoard({ doc: toDoc(boardOf([])), dek: other.dek, boardId: a.keys.boardId, ver: 2 }),
    );
    const b = bareRig({ server });
    expect(await b.engine.turnOn(await testSecret(0), okJob())).toEqual({
      kind: "problem",
      reason: "integrity",
    });
    expect(await b.dev.store.loadKeys(a.keys.boardId)).not.toBeNull();
    expect(readMarker(b.dev.kv)).not.toBeNull();
    expect(await b.dev.store.loadPending()).toBeNull();
  });

  test("a taken id (401) is restart and leaves nothing", async () => {
    const server = createFakeServer();
    const mine = await keysOf(0);
    const stranger = await keysOf(3);
    const t = createBoardTransport({
      request: server.request,
      clock: newDevice().clock,
      keys: { ...stranger, boardId: mine.boardId },
    });
    await t.put({
      baseVer: 0,
      envelope: await sealBoard({
        doc: toDoc(boardOf([])),
        dek: stranger.dek,
        boardId: mine.boardId,
        ver: 1,
      }),
      altcha: "x",
    });
    const b = bareRig({ server });
    expect(await b.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "restart" });
    expect(await b.dev.store.loadKeys(mine.boardId)).toBeNull();
    expect(readMarker(b.dev.kv)).toBeNull();
    expect(await b.dev.store.loadPending()).toBeNull();
  });
});

const hooks: { beforePut?: () => void } = {};
const atPut = (m: string) => {
  if (m === "PUT") hooks.beforePut?.();
};
type Setup = { run: (job: AltchaJob) => Promise<unknown>; clean: () => Promise<void>; r: BareRig };
const refusals: {
  name: string;
  arrange: (s: Setup) => AltchaJob | null;
  expected: CreateRefusal;
}[] = [
  {
    name: "507 full",
    arrange: (s) => ((hooks.beforePut = () => s.r.server.failNext(1, "full", 2, "PUT")), null),
    expected: { kind: "full" },
  },
  {
    name: "429",
    arrange: (s) => ((hooks.beforePut = () => s.r.server.failNext(1, "rate", 7)), null),
    expected: { kind: "rate", retryAfter: 7 },
  },
  {
    name: "a slow solve",
    arrange: () => failingJob(new AltchaError("deadline")),
    expected: { kind: "slow" },
  },
  {
    name: "an unsupported solver",
    arrange: () => failingJob(new AltchaError("unsupported")),
    expected: { kind: "refused" },
  },
  {
    name: "an exhausted solver",
    arrange: () => failingJob(new AltchaError("exhausted")),
    expected: { kind: "refused" },
  },
  {
    name: "a challenge fetch refused with 429",
    arrange: () =>
      failingJob(new AltchaError("fetch", { cause: new ApiError(429, "rate_limited", null, 30) })),
    expected: { kind: "rate", retryAfter: 30 },
  },
  {
    name: "two altcha refusals",
    arrange: () => ({ result: async () => "", renew: async () => "", cancel() {} }),
    expected: { kind: "refused" },
  },
];

describe("refusals leave nothing behind", () => {
  const flowsUnderTest: { name: string; make: () => Promise<Setup> }[] = [
    {
      name: "turn on",
      make: async () => {
        const r = bareRig({ altcha: okJob, before: atPut });
        const keys = await keysOf(0);
        return {
          r,
          run: async (job) => r.engine.turnOn(await testSecret(0), job),
          clean: async () => {
            expect(await r.dev.store.loadKeys(keys.boardId)).toBeNull();
            expect(readMarker(r.dev.kv)).toBeNull();
            expect(await r.dev.store.loadPending()).toBeNull();
            r.seen.length = 0;
            await r.engine.start();
            expect(r.seen).toEqual([]);
          },
        };
      },
    },
    {
      name: "replace kit",
      make: async () => {
        const r = await rig({ altcha: okJob, before: atPut });
        const fresh = await keysOf(1);
        return {
          r,
          run: async (job) => r.engine.replaceKit(await testSecret(1), job),
          clean: async () => {
            expect(await r.dev.store.loadKeys(fresh.boardId)).toBeNull();
            expect(await r.dev.store.loadPending()).toBeNull();
            expect(readMarker(r.dev.kv)!.boardId).toBe(r.keys.boardId);
            expect(r.server.board(r.keys.boardId)).toBeDefined();
          },
        };
      },
    },
    {
      name: "re-upload",
      make: async () => {
        const r = await rig({ altcha: okJob, before: atPut });
        r.server.drop(r.keys.boardId);
        await r.engine.syncNow();
        expect(status(r)).toEqual({ kind: "paused", reason: "gone" });
        return {
          r,
          run: (job) => r.engine.reupload(job),
          clean: async () => {
            expect(await r.dev.store.loadPending()).toBeNull();
            expect(readMarker(r.dev.kv)!.boardId).toBe(r.keys.boardId);
          },
        };
      },
    },
  ];
  for (const f of flowsUnderTest) {
    for (const c of refusals) {
      test(`${f.name}: ${c.name}`, async () => {
        hooks.beforePut = undefined;
        const s = await f.make();
        const job = c.arrange(s);
        expect(await s.run(job ?? okJob())).toEqual(c.expected);
        await s.clean();
      });
    }
    test(`${f.name}: an unreachable network keeps the record (where there is one)`, async () => {
      const s = await f.make();
      const job = failingJob(new AltchaError("fetch", { cause: new ApiError(0, "network") }));
      expect(await s.run(job)).toEqual({ kind: "offline" });
    });
  }

  test("a document too large for the create is tooLarge for turn on and replace", async () => {
    const r = await rig({ port: hugePort });
    expect(await r.engine.replaceKit(await testSecret(1), okJob())).toEqual({ kind: "tooLarge" });
    expect(await r.dev.store.loadPending()).toBeNull();
  });

  test("a resumed create refused each way leaves no record, tells the UI once, and does not loop", async () => {
    const cases: {
      name: string;
      prepare: (
        server: FakeServer,
        dev: Device,
      ) => Promise<Partial<Parameters<typeof attachBare>[2]>>;
      refusal: CreateRefusal["kind"];
    }[] = [
      {
        name: "full",
        prepare: async (s) => (s.failNext(1, "full", 2, "PUT"), {}),
        refusal: "full",
      },
      {
        name: "rate",
        prepare: async (s) => (s.failNext(1, "rate", 2, "PUT"), {}),
        refusal: "rate",
      },
      {
        name: "slow",
        prepare: async () => ({ altcha: () => failingJob(new AltchaError("deadline")) }),
        refusal: "slow",
      },
      {
        name: "refused",
        prepare: async () => ({ altcha: () => failingJob(new AltchaError("exhausted")) }),
        refusal: "refused",
      },
      { name: "tooLarge", prepare: async () => ({ port: hugePort }), refusal: "tooLarge" },
      {
        name: "restart",
        prepare: async (server) => {
          const mine = await keysOf(0);
          const stranger = await keysOf(3);
          const t = createBoardTransport({
            request: server.request,
            clock: newDevice().clock,
            keys: { ...stranger, boardId: mine.boardId },
          });
          await t.put({
            baseVer: 0,
            envelope: await sealBoard({
              doc: toDoc(boardOf([])),
              dek: stranger.dek,
              boardId: mine.boardId,
              ver: 1,
            }),
            altcha: "x",
          });
          return {};
        },
        refusal: "restart",
      },
    ];
    for (const c of cases) {
      const server = createFakeServer();
      const dev = newDevice();
      const keys = await strandedCreate(dev, 0);
      const extra = await c.prepare(server, dev);
      const r = attachBare(dev, server, { altcha: okJob, ...extra });
      await r.engine.start();
      expect(await dev.store.loadPending(), c.name).toBeNull();
      expect(await dev.store.loadKeys(keys.boardId), c.name).toBeNull();
      expect(readMarker(dev.kv), c.name).toBeNull();
      expect(r.notices, c.name).toEqual([
        { kind: "resume-refused", refusal: expect.objectContaining({ kind: c.refusal }) },
      ]);
      await r.engine.start();
      expect(r.notices, c.name).toHaveLength(1);
    }
  });

  test("a resumed create that finds an unreadable board clears the record, keeps keys and marker, and pauses", async () => {
    const server = createFakeServer();
    const first = await rig({ server });
    const other = await keysOf(9);
    server.rollback(
      first.keys.boardId,
      await sealBoard({
        doc: toDoc(boardOf([])),
        dek: other.dek,
        boardId: first.keys.boardId,
        ver: 2,
      }),
    );
    const dev = newDevice();
    const keys = await strandedCreate(dev, 0);
    const r = attachBare(dev, server, { altcha: okJob });
    await r.engine.start();
    expect(await dev.store.loadPending()).toBeNull();
    expect(await dev.store.loadKeys(keys.boardId)).not.toBeNull();
    expect(readMarker(dev.kv)).not.toBeNull();
    expect(status(r)).toEqual({ kind: "paused", reason: "integrity" });
  });

  test("a network failure keeps the record and the next start resumes it once", async () => {
    const server = createFakeServer();
    const dev = newDevice();
    await strandedCreate(dev, 0);
    const r = attachBare(dev, server, { altcha: okJob });
    server.failNext(1, "network");
    await r.engine.start();
    expect(await dev.store.loadPending()).not.toBeNull();
    await r.engine.start();
    expect(await dev.store.loadPending()).toBeNull();
    expect(server.log.filter((l) => l.baseVer === 0)).toHaveLength(1);
  });

  test("a create still pending on a dead network keeps the slow poll: no proof of work every 5 s", async () => {
    const server = createFakeServer();
    const dev = newDevice();
    await strandedCreate(dev, 0);
    const r = attachBare(dev, server, { altcha: okJob });
    server.failNext(1, "network");
    await r.engine.start();
    expect(await dev.store.loadPending()).not.toBeNull();
    expect(r.engine.status().kind).toBe("offline");
    expect(r.timers.scheduled()).toEqual([SLOW_POLL_MS]);
  });
});

/** The first device finds a signing seed that starts with a zero byte, as a typed wrong kit can. */
async function zeroSeedKit() {
  const draw = seeded(1);
  for (let n = 0; n < 5000; n++) {
    const secret = draw(16);
    if ((await signSeedOf(secret))[0] === 0) return secret;
  }
  throw new Error("no zero-seed kit found");
}

describe("join with a kit", () => {
  test("a wrong kit and a kit with a zero-seed byte are notFound and store nothing", async () => {
    const r = bareRig();
    expect(await r.engine.joinWithKit(await testSecret(4))).toEqual({ kind: "notFound" });
    expect(await r.engine.joinWithKit(await zeroSeedKit())).toEqual({ kind: "notFound" });
    expect(readMarker(r.dev.kv)).toBeNull();
    expect(await r.dev.store.loadPending()).toBeNull();
  });

  test("a good kit merges this device's tasks in and pushes them; the same kit again is a no-op", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    a.dev.port.add("from a");
    await a.engine.syncNow();
    const b = bareRig({ server });
    b.dev.port.add("from b");
    expect(await b.engine.joinWithKit(await testSecret(0))).toEqual({
      kind: "joined",
      merged: true,
    });
    expect(await serverTitles(server, 0)).toEqual(["from a", "from b"]);
    expect(status(b)).toEqual({ kind: "synced" });
    // A joined device has accepted today's terms as much as one that turned sync on.
    expect(b.dev.kv.get(KEYS.noticeSeen)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    b.seen.length = 0;
    expect(await b.engine.joinWithKit(await testSecret(0))).toEqual({ kind: "same" });
    expect(b.seen).toEqual([]);
  });

  test("merged is true only when this device held something and the pull changed it", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    a.dev.port.add("from a");
    await a.engine.syncNow();
    // An empty device: the pull changes its board, but nothing was merged with anything.
    const empty = bareRig({ server });
    expect(await empty.engine.joinWithKit(await testSecret(0))).toEqual({
      kind: "joined",
      merged: false,
    });
    expect(titlesOf(empty.dev.port.doc())).toEqual(["from a"]);
    // A device with a task, the server board unchanged for it: nothing came in.
    const other = createFakeServer();
    await rig({ server: other });
    const held = bareRig({ server: other });
    held.dev.port.add("mine");
    expect(await held.engine.joinWithKit(await testSecret(0))).toEqual({
      kind: "joined",
      merged: false,
    });
  });

  test("a different kit asks first; declining changes nothing; the gone case skips the question", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const second = await rig({ server, secret: 2 });
    let asked = 0;
    const decline = async () => (asked++, false);
    expect(await a.engine.joinWithKit(await testSecret(2), { confirmSwitch: decline })).toEqual({
      kind: "declined",
    });
    expect(asked).toBe(1);
    expect(readMarker(a.dev.kv)!.boardId).toBe(a.keys.boardId);
    expect(await a.dev.store.loadKeys(second.keys.boardId)).toBeNull();
    expect(
      await a.engine.joinWithKit(await testSecret(2), { confirmSwitch: async () => true }),
    ).toMatchObject({ kind: "joined" });
    expect(readMarker(a.dev.kv)!.boardId).toBe(second.keys.boardId);
    expect(await a.dev.store.loadKeys(a.keys.boardId)).toBeNull();
    expect(await a.dev.store.loadState(a.keys.boardId)).toBeNull();
    const c = await rig({ server, secret: 5 });
    expect(await c.engine.joinWithKit(await testSecret(2))).toMatchObject({ kind: "joined" });
  });

  test("a stopped device that enters its own kit gets its keys back (B1)", async () => {
    const r = await rig({ altcha: okJob });
    await r.dev.store.deleteBoard(r.keys.boardId);
    await r.engine.syncNow();
    expect(status(r)).toEqual({ kind: "stopped" });
    expect(await r.engine.joinWithKit(await testSecret(0))).toEqual({
      kind: "joined",
      merged: false,
    });
    expect(await r.dev.store.loadKeys(r.keys.boardId)).not.toBeNull();
    expect(status(r)).toEqual({ kind: "synced" });
  });

  test("a newer schemaVersion is problem update and stores nothing", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    server.rollback(
      a.keys.boardId,
      await sealBoard({
        doc: { schemaVersion: SCHEMA_VERSION + 1 } as unknown as BoardDoc,
        dek: a.keys.dek,
        boardId: a.keys.boardId,
        ver: 2,
      }),
    );
    const b = bareRig({ server });
    expect(await b.engine.joinWithKit(await testSecret(0))).toEqual({
      kind: "problem",
      reason: "update",
    });
    expect(readMarker(b.dev.kv)).toBeNull();
    expect(await b.dev.store.loadKeys(a.keys.boardId)).toBeNull();
  });

  test("a store that refuses the merge switches nothing", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    a.dev.port.add("from a");
    await a.engine.syncNow();
    let full = false;
    const kv = memoryKV((op, key) =>
      full && op === "set" && key === KEYS.board
        ? new DOMException("q", "QuotaExceededError")
        : null,
    );
    const old = await rig({ server, secret: 6, dev: newDevice(undefined, { kv }) });
    full = true;
    expect(
      await old.engine.joinWithKit(await testSecret(0), { confirmSwitch: async () => true }),
    ).toEqual({ kind: "problem", reason: "unreadable" });
    expect(readMarker(old.dev.kv)!.boardId).toBe(old.keys.boardId);
    expect(await old.dev.store.loadKeys(a.keys.boardId)).toBeNull();
  });
});

describe("replace the kit", () => {
  test("another device then sees gone; the new board starts at its own version with no rollback", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const b = attachBare(newDevice(), server);
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    a.dev.port.add("one");
    expect(await a.engine.replaceKit(await testSecret(1), okJob())).toEqual({ kind: "replaced" });
    expect(a.notices).toEqual([{ kind: "replaced" }]);
    const fresh = await keysOf(1);
    expect(readMarker(a.dev.kv)!.boardId).toBe(fresh.boardId);
    expect(server.board(a.keys.boardId)).toBeUndefined();
    expect((await a.dev.store.loadState(fresh.boardId))!.maxSeenVer).toBe(1);
    expect(await a.dev.store.loadKeys(a.keys.boardId)).toBeNull();
    await a.engine.syncNow();
    expect(a.notices).toEqual([{ kind: "replaced" }]);
    await b.engine.syncNow();
    expect(status(b)).toEqual({ kind: "paused", reason: "gone" });
  });

  test("a racing replace loses: it deletes its own new board and pauses replaced", async () => {
    const server = createFakeServer();
    const a = await rig({ server, altcha: okJob });
    const b = attachBare(newDevice(), server, { altcha: okJob });
    await seedDevice(b.dev, server, await testSecret(0), { create: false });
    await b.engine.replaceKit(await testSecret(3), okJob());
    expect(await a.engine.replaceKit(await testSecret(1), okJob())).toEqual({
      kind: "replacedElsewhere",
    });
    const mine = await keysOf(1);
    expect(server.board(mine.boardId)).toBeUndefined();
    expect(await a.dev.store.loadKeys(mine.boardId)).toBeNull();
    expect(await a.dev.store.loadPending()).toBeNull();
    expect(status(a)).toEqual({ kind: "paused", reason: "replaced" });
    await a.engine.syncNow();
    expect(status(a)).toEqual({ kind: "paused", reason: "replaced" });
  });

  test("a first-attempt 404 where the marker already names the new board deletes nothing", async () => {
    const server = createFakeServer();
    let a!: Rig;
    const fresh = await keysOf(1);
    a = await rig({
      server,
      altcha: okJob,
      before: async (m) => {
        if (m === "DELETE") {
          server.drop(a.keys.boardId);
          writeMarker(a.dev.kv, { v: 1, boardId: fresh.boardId, state: "on" });
          await a.dev.store.savePending(null);
        }
      },
    });
    expect(await a.engine.replaceKit(await testSecret(1), okJob())).toEqual({ kind: "replaced" });
    expect(server.board(fresh.boardId)).toBeDefined();
    expect(server.log.filter((l) => l.method === "DELETE")).toHaveLength(0);
  });

  test("every I/O point of a replace: the old kit or the new one, never both and never neither", async () => {
    async function attempt(crashAt: number | null) {
      let points = 0;
      let armed = false;
      const hit = () => {
        points++;
        if (armed && points === crashAt) throw new Error("crash");
      };
      const kv = memoryKV((op, key) => {
        if (armed && op === "set" && key === KEYS.sync) hit();
        return null;
      });
      const dev = newDevice(undefined, {
        kv,
        store: memoryStore({ beforeWrite: () => armed && hit() }),
      });
      const server = createFakeServer();
      // GETs are the best-effort cycle before a replace, which swallows errors by design.
      const r = attachBare(dev, server, {
        before: (m) => void (armed && m !== "GET" && hit()),
        after: (m) => void (armed && m !== "GET" && hit()),
        altcha: okJob,
      });
      const { keys } = await seedDevice(dev, server, await testSecret(0), { create: true });
      armed = true;
      const run = r.engine.replaceKit(await testSecret(1), okJob());
      if (crashAt === null) await run;
      else await expect(run).rejects.toThrow("crash");
      armed = false;
      return { points, dev, server, old: keys };
    }
    const total = (await attempt(null)).points;
    const fresh = await keysOf(1);
    for (let k = 1; k <= total; k++) {
      const { dev, server, old } = await attempt(k);
      const r = attachBare(dev, server, { altcha: okJob });
      await r.engine.start();
      const label = `crash at ${k}`;
      expect(await dev.store.loadPending(), label).toBeNull();
      const marker = readMarker(dev.kv)!.boardId;
      if (marker === fresh.boardId) {
        expect(server.board(fresh.boardId), label).toBeDefined();
        expect(server.board(old.boardId), label).toBeUndefined();
        expect(await dev.store.loadKeys(fresh.boardId), label).not.toBeNull();
        expect(await dev.store.loadKeys(old.boardId), label).toBeNull();
      } else {
        expect(marker, label).toBe(old.boardId);
        expect(server.board(old.boardId), label).toBeDefined();
        expect(server.board(fresh.boardId), label).toBeUndefined();
      }
      expect(status(r).kind, label).toBe("synced");
    }
  });

  test("two tabs resuming one rotation: only the new board is left, and nobody deletes it", async () => {
    for (const phase of ["creating", "deleting-old"] as const) {
      const server = createFakeServer();
      const dev = newDevice();
      const { keys: old } = await seedDevice(dev, server, await testSecret(0), { create: true });
      const fresh = await keysOf(1);
      await dev.store.saveKeys({
        boardId: fresh.boardId,
        publicKey: fresh.publicKey,
        dek: fresh.dek,
        signKey: fresh.signKey,
      });
      await dev.store.savePending({
        kind: "rotation",
        oldBoardId: old.boardId,
        newBoardId: fresh.boardId,
        phase,
      });
      if (phase === "deleting-old") {
        const t = createBoardTransport({ request: server.request, clock: dev.clock, keys: fresh });
        await t.put({
          baseVer: 0,
          envelope: await sealBoard({
            doc: dev.port.doc(),
            dek: fresh.dek,
            boardId: fresh.boardId,
            ver: 1,
          }),
          altcha: "seed-new",
        });
      }
      const a = attachBare(dev, server, { altcha: okJob });
      const b = attachBare(newDevice(dev), server, { altcha: okJob });
      await Promise.all([a.engine.start(), b.engine.start()]);
      await a.engine.syncNow();
      await b.engine.syncNow();
      expect(server.board(old.boardId), phase).toBeUndefined();
      expect(server.board(fresh.boardId), phase).toBeDefined();
      expect(readMarker(dev.kv)!.boardId, phase).toBe(fresh.boardId);
      expect(await dev.store.loadKeys(fresh.boardId), phase).not.toBeNull();
      expect(
        server.log.filter((l) => l.method === "DELETE"),
        phase,
      ).toHaveLength(1);
      expect(await dev.store.loadPending(), phase).toBeNull();
    }
  });

  test("a resumed deleting-old whose old board is already gone finishes", async () => {
    const server = createFakeServer();
    const dev = newDevice();
    const { keys: old } = await seedDevice(dev, server, await testSecret(0), { create: true });
    const fresh = await keysOf(1);
    await dev.store.saveKeys({
      boardId: fresh.boardId,
      publicKey: fresh.publicKey,
      dek: fresh.dek,
      signKey: fresh.signKey,
    });
    const t = createBoardTransport({ request: server.request, clock: dev.clock, keys: fresh });
    await t.put({
      baseVer: 0,
      envelope: await sealBoard({
        doc: dev.port.doc(),
        dek: fresh.dek,
        boardId: fresh.boardId,
        ver: 1,
      }),
      altcha: "seed-new",
    });
    server.drop(old.boardId);
    await dev.store.savePending({
      kind: "rotation",
      oldBoardId: old.boardId,
      newBoardId: fresh.boardId,
      phase: "deleting-old",
    });
    const r = attachBare(dev, server, { altcha: okJob });
    await r.engine.start();
    expect(readMarker(dev.kv)!.boardId).toBe(fresh.boardId);
    expect(await dev.store.loadPending()).toBeNull();
    expect(server.board(fresh.boardId)).toBeDefined();
    expect(status(r)).toEqual({ kind: "synced" });
  });
});

describe("re-upload, turn off, delete", () => {
  test("re-upload creates again with ver = maxSeenVer + 1 and returns to synced; not from other states", async () => {
    const r = await rig({ altcha: okJob });
    expect(await r.engine.reupload(okJob())).toEqual({ kind: "error" });
    for (const t of ["a", "b"]) {
      r.dev.port.add(t);
      await r.engine.syncNow();
    }
    r.server.drop(r.keys.boardId);
    await r.engine.syncNow();
    expect(status(r)).toEqual({ kind: "paused", reason: "gone" });
    expect(await r.engine.reupload(okJob())).toEqual({ kind: "ok" });
    expect(r.server.board(r.keys.boardId)!.ver).toBe(4);
    expect(status(r)).toEqual({ kind: "synced" });
    expect(await serverTitles(r.server, 0)).toEqual(["a", "b"]);
  });

  test("turn off keeps the board and removes keys, state and marker", async () => {
    const r = await rig();
    r.dev.port.add("mine");
    await r.engine.syncNow();
    await r.engine.turnOff();
    expect(status(r)).toEqual({ kind: "off" });
    expect(readMarker(r.dev.kv)).toBeNull();
    expect(await r.dev.store.loadKeys(r.keys.boardId)).toBeNull();
    expect(await r.dev.store.loadState(r.keys.boardId)).toBeNull();
    expect(titlesOf(r.dev.port.doc())).toEqual(["mine"]);
    expect(r.server.board(r.keys.boardId)).toBeDefined();
  });

  test("delete: offline changes nothing; online removes the server board and then turns off", async () => {
    const r = await rig();
    r.server.failNext(1, "network");
    expect(await r.engine.deleteBoard()).toBe("offline");
    expect(readMarker(r.dev.kv)).not.toBeNull();
    expect(await r.engine.deleteBoard()).toBe("deleted");
    expect(r.server.board(r.keys.boardId)).toBeUndefined();
    expect(readMarker(r.dev.kv)).toBeNull();
    expect(status(r)).toEqual({ kind: "off" });
  });

  test("a flow waits for the cycle already running and the cycle leaves nothing behind", async () => {
    let release!: () => void;
    const hold = new Promise<void>((res) => (release = res));
    let held = false;
    const r = await rig({
      before: async (m) => {
        if (m === "GET" && !held) {
          held = true;
          await hold;
        }
      },
    });
    r.dev.port.add("x");
    const cycle = r.engine.syncNow();
    await new Promise((res) => setTimeout(res, 0));
    const off = r.engine.turnOff();
    await new Promise((res) => setTimeout(res, 50));
    expect(readMarker(r.dev.kv)).not.toBeNull(); // the flow waits for the cycle
    release();
    await Promise.all([cycle, off]);
    expect(status(r)).toEqual({ kind: "off" });
    expect(await r.dev.store.loadState(r.keys.boardId)).toBeNull();
  });
});

describe("every flow runs under the flow lock", () => {
  // WebCrypto answers on another thread, so give a flow that is not blocked time to get going.
  const tick = () => new Promise((res) => setTimeout(res, 40));
  /** Holds the lock, starts the flow, shows that nothing moved, then releases it. */
  async function held<T>(dev: Device, start: () => Promise<T>, unchanged: () => Promise<void>) {
    let release!: () => void;
    const holder = dev.lock.run(() => new Promise<void>((res) => (release = res)));
    const flow = start();
    await tick();
    await unchanged();
    release();
    await holder;
    return flow;
  }

  test("turn on", async () => {
    const r = bareRig({ altcha: okJob });
    const keys = await keysOf(0);
    const out = await held(
      r.dev,
      async () => r.engine.turnOn(await testSecret(0), okJob()),
      async () => {
        expect(await r.dev.store.loadKeys(keys.boardId)).toBeNull();
        expect(await r.dev.store.loadPending()).toBeNull();
        expect(readMarker(r.dev.kv)).toBeNull();
        expect(r.server.log).toEqual([]);
      },
    );
    expect(out).toEqual({ kind: "on" });
  });

  test("replace kit", async () => {
    const r = await rig({ altcha: okJob });
    const fresh = await keysOf(1);
    const before = r.server.log.length;
    const out = await held(
      r.dev,
      async () => r.engine.replaceKit(await testSecret(1), okJob()),
      async () => {
        expect(await r.dev.store.loadKeys(fresh.boardId)).toBeNull();
        expect(await r.dev.store.loadPending()).toBeNull();
        expect(readMarker(r.dev.kv)!.boardId).toBe(r.keys.boardId);
        expect(r.server.log.length).toBe(before);
      },
    );
    expect(out).toEqual({ kind: "replaced" });
  });

  test("join with a kit", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const other = await rig({ server, secret: 2 });
    const out = await held(
      a.dev,
      async () => a.engine.joinWithKit(await testSecret(2)),
      async () => {
        expect(await a.dev.store.loadKeys(other.keys.boardId)).toBeNull();
        expect(readMarker(a.dev.kv)!.boardId).toBe(a.keys.boardId);
      },
    );
    expect(out).toMatchObject({ kind: "joined" });
  });

  test("a cycle in this tab is skipped while a flow runs, though no record exists", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    await rig({ server, secret: 2 });
    let release!: () => void;
    const ask = new Promise<boolean>((res) => (release = () => res(true)));
    const flow = a.engine.joinWithKit(await testSecret(2), { confirmSwitch: () => ask });
    await tick();
    a.seen.length = 0;
    await a.engine.syncNow();
    expect(a.seen).toEqual([]);
    release();
    expect(await flow).toMatchObject({ kind: "joined" });
  });

  test("turn off", async () => {
    const r = await rig();
    await held(
      r.dev,
      () => r.engine.turnOff(),
      async () => {
        expect(readMarker(r.dev.kv)).not.toBeNull();
        expect(await r.dev.store.loadKeys(r.keys.boardId)).not.toBeNull();
      },
    );
    expect(readMarker(r.dev.kv)).toBeNull();
  });

  test("delete my board", async () => {
    const r = await rig();
    const out = await held(
      r.dev,
      () => r.engine.deleteBoard(),
      async () => {
        expect(r.server.board(r.keys.boardId)).toBeDefined();
        expect(readMarker(r.dev.kv)).not.toBeNull();
      },
    );
    expect(out).toBe("deleted");
  });

  test("re-upload", async () => {
    const r = await rig({ altcha: okJob });
    r.server.drop(r.keys.boardId);
    await r.engine.syncNow();
    const out = await held(
      r.dev,
      () => r.engine.reupload(okJob()),
      async () => expect(r.server.board(r.keys.boardId)).toBeUndefined(),
    );
    expect(out).toEqual({ kind: "ok" });
  });
});

describe("review fixes: clock, probes, guards and results", () => {
  const tick = () => new Promise((res) => setTimeout(res, 40));

  test("m1: a create with the clock a day off pauses clock and keeps the record", async () => {
    const r = bareRig({ altcha: okJob });
    r.server.setSkew(2 * 86_400_000);
    expect(await r.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "offline" });
    expect(status(r)).toEqual({ kind: "paused", reason: "clock" });
    expect(await r.dev.store.loadPending()).not.toBeNull();
    r.server.setSkew(0);
    await r.engine.start();
    expect(status(r)).toEqual({ kind: "synced" });
    expect(await r.dev.store.loadPending()).toBeNull();
  });

  test("m2: a resumed create looks for the board before solving, and never solves for an existing one", async () => {
    const server = createFakeServer();
    const first = await rig({ server });
    first.dev.port.add("there");
    await first.engine.syncNow();
    const dev = newDevice();
    const keys = await strandedCreate(dev, 0);
    let solves = 0;
    const counting = () => (solves++, okJob());
    let refuse = true;
    const r = attachBare(dev, server, {
      altcha: counting,
      port: (d) => ({
        ...d.port,
        mergeRemote: (doc) =>
          refuse ? { kind: "failed", reason: "full" } : d.port.mergeRemote(doc),
      }),
    });
    for (let i = 0; i < 3; i++) await r.engine.start();
    expect(solves).toBe(0);
    expect(await dev.store.loadPending()).not.toBeNull();
    refuse = false;
    await r.engine.start();
    expect(solves).toBe(0);
    expect(await dev.store.loadPending()).toBeNull();
    expect(dev.port.doc().tasks.map((t) => t.title)).toEqual(["there"]);
    expect(status(r)).toEqual({ kind: "synced" });
    void keys;
  });

  test("m2: with no board yet the resume solves once", async () => {
    const dev = newDevice();
    await strandedCreate(dev, 0);
    let solves = 0;
    const r = attachBare(dev, createFakeServer(), { altcha: () => (solves++, okJob()) });
    await r.engine.start();
    expect(solves).toBe(1);
    expect(await dev.store.loadPending()).toBeNull();
  });

  test("m4: replaced belongs to its board: after the marker moves, a 404 is gone", async () => {
    const server = createFakeServer();
    const a = await rig({ server, altcha: okJob });
    const b = attachBare(newDevice(a.dev), server, { altcha: okJob });
    const c = bareRig({ server, altcha: okJob });
    await seedDevice(c.dev, server, await testSecret(0), { create: false });
    await c.engine.replaceKit(await testSecret(3), okJob());
    expect(await b.engine.replaceKit(await testSecret(1), okJob())).toEqual({
      kind: "replacedElsewhere",
    });
    expect(status(b)).toEqual({ kind: "paused", reason: "replaced" });
    const seven = await rig({ server, secret: 7 });
    expect(await a.engine.joinWithKit(await testSecret(7))).toMatchObject({ kind: "joined" });
    server.drop(seven.keys.boardId);
    await b.engine.syncNow();
    expect(status(b)).toEqual({ kind: "paused", reason: "gone" });
  });

  test("m5: no second pending record: a stuck replace is not overwritten, turn on is refused while on", async () => {
    const server = createFakeServer();
    const r = await rig({ server, altcha: okJob });
    server.failNext(1, "network", null, "DELETE");
    expect(await r.engine.replaceKit(await testSecret(1), okJob())).toEqual({ kind: "offline" });
    const stuck = await r.dev.store.loadPending();
    expect(stuck).toMatchObject({ kind: "rotation", phase: "deleting-old" });
    const second = await keysOf(2);
    expect(await r.engine.replaceKit(await testSecret(2), okJob())).toEqual({ kind: "refused" });
    expect(await r.dev.store.loadPending()).toEqual(stuck);
    expect(await r.dev.store.loadKeys(second.boardId)).toBeNull();
    expect(server.board(second.boardId)).toBeUndefined();
    expect(await r.engine.turnOn(await testSecret(4), okJob())).toEqual({ kind: "refused" });
    expect(await r.dev.store.loadPending()).toEqual(stuck);
    // The stuck replace itself is still finished by the next start.
    await r.engine.start();
    expect(await r.dev.store.loadPending()).toBeNull();
    expect(server.board(r.keys.boardId)).toBeUndefined();
  });

  test("m5: turn on while already on is refused and changes nothing", async () => {
    const r = await rig({ altcha: okJob });
    expect(await r.engine.turnOn(await testSecret(4), okJob())).toEqual({ kind: "refused" });
    expect(readMarker(r.dev.kv)!.boardId).toBe(r.keys.boardId);
    expect(await r.dev.store.loadKeys((await keysOf(4)).boardId)).toBeNull();
  });

  test("m6: turn off clears the record before the marker, so a failure cannot bring the board back", async () => {
    let armed = false;
    const dev = newDevice(undefined, {
      store: memoryStore({
        beforeWrite: (op) => {
          if (armed && op === "deleteBoard") throw new Error("idb");
        },
      }),
    });
    await strandedCreate(dev, 0);
    const r = attachBare(dev, createFakeServer(), { altcha: okJob });
    armed = true;
    await expect(r.engine.turnOff()).rejects.toThrow("idb");
    armed = false;
    expect(await dev.store.loadPending()).toBeNull();
    await r.engine.start();
    expect(r.server.log).toEqual([]);
  });

  test("m6: a cycle in another tab cannot bring the state back after turn off", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    let held = false;
    a.dev.port.add("x");
    const b = attachBare(newDevice(a.dev), server, {
      before: async (m) => {
        if (m === "GET" && !held) {
          held = true;
          await gate;
        }
      },
    });
    const cycle = b.engine.syncNow();
    await tick();
    await a.engine.turnOff();
    release();
    await cycle;
    expect(await a.dev.store.loadState(a.keys.boardId)).toBeNull();
    expect(server.log.filter((l) => l.method === "PUT")).toHaveLength(1);
  });

  test("m7: a cycle abandons its push when the marker moved to another board", async () => {
    const server = createFakeServer();
    const a = await rig({ server });
    const other = await keysOf(5);
    a.dev.port.add("x");
    const b = attachBare(newDevice(a.dev), server, {
      port: (d) => ({
        ...d.port,
        doc: () => {
          writeMarker(d.kv, { v: 1, boardId: other.boardId, state: "on" });
          return d.port.doc();
        },
      }),
    });
    const before = server.log.length;
    await b.engine.syncNow();
    expect(server.log.slice(before).filter((l) => l.method === "PUT")).toEqual([]);
  });

  test("m8: no flow rejects with an API or proof error", async () => {
    // The adopting GET after a create race is rate limited.
    const server = createFakeServer();
    await rig({ server });
    server.omitConflictBoard(true);
    server.failNext(1, "rate", 3, "GET");
    const b = bareRig({ server, altcha: okJob });
    // The create PUT answers 409 without the board; the signed GET is then refused with 429.
    expect(await b.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "offline" });
    expect(await b.dev.store.loadPending()).not.toBeNull();

    // A create race lost to another key: the GET says 401, so the id is taken.
    const s2 = createFakeServer();
    s2.raceNextCreateWithOtherKey();
    const c = bareRig({ server: s2 });
    expect(await c.engine.turnOn(await testSecret(0), okJob())).toEqual({ kind: "restart" });
    expect(await c.dev.store.loadKeys((await keysOf(0)).boardId)).toBeNull();
    expect(await c.dev.store.loadPending()).toBeNull();

    // A job that fails with something else is a refusal, not a rejection and not a loop.
    const d = bareRig();
    expect(await d.engine.turnOn(await testSecret(0), failingJob(new Error("boom")))).toEqual({
      kind: "refused",
    });
    expect(await d.dev.store.loadPending()).toBeNull();
    const dev = newDevice();
    await strandedCreate(dev, 0);
    const e = attachBare(dev, createFakeServer(), { altcha: () => failingJob(new Error("boom")) });
    await e.engine.start();
    expect(await dev.store.loadPending()).toBeNull();
    expect(e.notices).toEqual([{ kind: "resume-refused", refusal: { kind: "refused" } }]);

    // Joining while the server answers with a page that is not JSON is offline.
    const f = bareRig({ server });
    server.failNext(1, "html");
    expect(await f.engine.joinWithKit(await testSecret(0))).toEqual({ kind: "offline" });
  });

  test("m11: a lost replace whose new board cannot be deleted keeps the keys and the record, and retries", async () => {
    const server = createFakeServer();
    const a = await rig({ server, altcha: okJob });
    const c = attachBare(newDevice(), server, { altcha: okJob });
    await seedDevice(c.dev, server, await testSecret(0), { create: false });
    await c.engine.replaceKit(await testSecret(3), okJob());
    const mine = await keysOf(1);
    let deletes = 0;
    const lost = attachBare(a.dev, server, {
      altcha: okJob,
      before: (m) => {
        if (m === "DELETE" && ++deletes === 2) server.failNext(1, "network", null, "DELETE");
      },
    });
    expect(await lost.engine.replaceKit(await testSecret(1), okJob())).toEqual({ kind: "offline" });
    expect(await a.dev.store.loadKeys(mine.boardId)).not.toBeNull();
    expect(server.board(mine.boardId)).toBeDefined();
    expect(await a.dev.store.loadPending()).toMatchObject({ phase: "dropping-new" });
    await lost.engine.start();
    expect(server.board(mine.boardId)).toBeUndefined();
    expect(await a.dev.store.loadPending()).toBeNull();
    expect(status(lost)).toEqual({ kind: "paused", reason: "replaced" });
  });
});
