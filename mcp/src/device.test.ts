import { expect, test } from "vitest";
import { ApiError } from "../../src/lib/api";
import { INBOX_ID, toBoard, type Board } from "../../src/board/lib/model";
import { addTask, editTask } from "../../src/board/lib/ops";
import { parseBoardDoc } from "../../src/board/lib/schema";
import { sealBoard } from "../../src/sync/crypto/envelope";
import { createFakeServer } from "../../src/sync/engine/fake-api";
import { openRemote } from "../../src/sync/engine/open";
import { fakeTimers, newDevice, seedDevice, testSecret } from "../../src/sync/engine/test-support";
import { createDevice } from "./device";
import { ToolError } from "./messages";
import { rig } from "./test-rig";

const add = (title: string) => (d: Board, now: number) => {
  const id = crypto.randomUUID();
  addTask(d, { id, projectId: INBOX_ID, title, priority: null }, now);
  return id;
};
const titles = (b: Board) => [...b.tasks.values()].map((t) => t.title).sort();
const puts = (r: Awaited<ReturnType<typeof rig>>) =>
  r.server.log.filter((l) => l.method === "PUT").length;
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "resolved";
  } catch (err) {
    return err instanceof ToolError ? err.code : `threw ${String(err)}`;
  }
};

test("joining reads the board and pushes nothing", async () => {
  const r = await rig();
  r.browser.port.add("from the browser");
  await r.tab.engine.start();
  const before = puts(r);
  expect(await r.device.read(titles)).toEqual(["from the browser"]);
  expect(puts(r)).toBe(before);
});

test("a write is saved: the server holds it and a fresh device opens it", async () => {
  const r = await rig();
  const w = await r.device.write(add("from the agent"));
  expect(w.sync).toEqual({ sync: "saved", raced: false });
  const opened = await openRemote(r.server.board(r.keys.boardId), r.keys);
  expect(opened.ok && parseBoardDoc(opened.doc)?.tasks.map((t) => t.title)).toEqual([
    "from the agent",
  ]);
});

test("a PUT that fails is held, not an error, and the next call completes it once", async () => {
  const r = await rig();
  r.server.failNext(1, "network", null, "PUT");
  const w = await r.device.write(add("held"));
  expect(w.sync).toEqual({ sync: "held", reason: "offline" });
  const before = puts(r); // the refused PUT never reached the server's log
  expect(await r.device.read(titles)).toEqual(["held"]);
  expect(puts(r) - before).toBe(1);
  const opened = await openRemote(r.server.board(r.keys.boardId), r.keys);
  expect(opened.ok && opened.doc.tasks.map((t) => t.title)).toEqual(["held"]);
});

// "saved" is the state's (nothing left to push), not the status's: the change changes nothing,
// then the sync's GET fails (status offline) with nothing left to push.
test("a write with nothing left to push is saved even when the sync after it fails", async () => {
  const r = await rig();
  await r.device.read(titles);
  const w = await r.device.write(() => void r.server.failNext(1, "network", null, "GET"));
  expect(w.sync).toEqual({ sync: "saved", raced: false });
});

test("a held write gives the status's reason: a PUT refused as rate-limited is busy", async () => {
  const r = await rig();
  await r.device.read(titles);
  r.server.failNext(1, "rate", 1, "PUT");
  expect((await r.device.write(add("later"))).sync).toEqual({ sync: "held", reason: "busy" });
});

test("a PUT whose answer is lost is seen as saved on the next call, with no duplicate", async () => {
  const r = await rig();
  r.lose.nextPut = true;
  const w = await r.device.write(add("lost answer"));
  expect(w.sync.sync).toBe("held");
  const before = puts(r);
  expect(await r.device.read(titles)).toEqual(["lost answer"]);
  expect(puts(r)).toBe(before);
});

test("a pull that fails is an error and nothing changes", async () => {
  const r = await rig();
  await r.device.read(titles); // joined: while joining, every API failure reads as offline
  r.server.failNext(1, "network", null, "GET");
  expect(await codeOf(r.device.write(add("never")))).toBe("offline");
  r.server.failNext(1, "rate", 1, "GET");
  expect(await codeOf(r.device.write(add("never")))).toBe("busy");
  expect(await r.device.read(titles)).toEqual([]);
});

test("a refusal inside the change, an invalid draft and an oversize draft change nothing", async () => {
  const r = await rig();
  const refuse = () => {
    throw new ToolError("noTask");
  };
  expect(await codeOf(r.device.write(refuse))).toBe("noTask");
  const invalid = (d: Board, now: number) => {
    const id = add("x")(d, now);
    d.tasks.get(id)!.title = "";
  };
  expect(await codeOf(r.device.write(invalid))).toBe("fault");
  const huge = (d: Board, now: number) => {
    for (let i = 0; i < 60; i++)
      editTask(d, add(`t${i}`)(d, now), { body: "x".repeat(10_000) }, now);
  };
  expect(await codeOf(r.device.write(huge))).toBe("tooLarge");
  expect(await r.device.read(titles)).toEqual([]);
  expect(puts(r)).toBe(1); // the seed only
});

test("a write that loses the race gets a 409, merges and is saved beside the other edit", async () => {
  const r = await rig();
  await r.tab.engine.start();
  await r.device.read(titles);
  // The other device pushes after this one pulled and before its PUT arrives.
  r.before.nextPut = async () => {
    r.browser.port.add("browser");
    await r.tab.engine.syncNow();
  };
  const before = puts(r);
  const w = await r.device.write(add("agent"));
  // The merge brought the other edit in, so the board is not what this call wrote: raced.
  expect(w.sync).toEqual({ sync: "saved", raced: true });
  expect(puts(r) - before).toBe(3); // the browser's, this device's refused one, its retry
  await r.tab.engine.syncNow();
  expect(titles(toBoard(r.browser.port.doc()))).toEqual(["agent", "browser"]);
  expect(await r.device.read(titles)).toEqual(["agent", "browser"]);
});

test("a write another device overtakes on the same task is saved, says it raced, and the other value stands", async () => {
  const r = await rig();
  const id = (await r.device.write(add("first"))).value;
  const other = r.other();
  // The other device edits the same task after this one pulled and before its PUT arrives:
  // this PUT gets a 409, and the merge keeps the other device's later edit.
  r.before.nextPut = async () => {
    await other.write((d, now) => editTask(d, id, { title: "the other device's" }, now));
  };
  const w = await r.device.write((d, now) => editTask(d, id, { title: "the agent's" }, now));
  expect(w.sync).toEqual({ sync: "saved", raced: true });
  expect(await r.device.read((b) => b.tasks.get(id)!.title)).toBe("the other device's");
});

test("a write whose call was already cancelled changes nothing", async () => {
  const r = await rig();
  await r.device.read(titles);
  const before = puts(r);
  expect(await codeOf(r.device.write(add("cancelled"), AbortSignal.abort()))).toBe("fault");
  expect(puts(r)).toBe(before);
  expect(await r.device.read(titles)).toEqual([]);
  expect(r.lines).toContain("a cancelled call was dropped before its change");
});

test("a write cancelled while it waits behind another call is dropped, and the first is saved", async () => {
  const r = await rig();
  await r.device.read(titles);
  const before = puts(r);
  const cancel = new AbortController();
  const first = r.device.write(add("first"));
  const second = r.device.write(add("second"), cancel.signal);
  cancel.abort();
  expect((await first).sync).toEqual({ sync: "saved", raced: false });
  expect(await codeOf(second)).toBe("fault");
  expect(puts(r) - before).toBe(1);
  expect(await r.device.read(titles)).toEqual(["first"]);
});

test("a write cancelled during its own pull is dropped", async () => {
  const server = createFakeServer();
  const secret = await testSecret(4);
  await seedDevice(newDevice(), server, secret, { create: true });
  const cancel = new AbortController();
  let abortOnGet = false;
  const device = createDevice({
    secret: new Uint8Array(secret),
    request: async (method, path, init) => {
      if (method === "GET" && abortOnGet) cancel.abort();
      return (await server.request(method, path, init)) as never;
    },
    log: () => undefined,
    timers: fakeTimers(),
  });
  await device.read(titles); // joined
  const before = server.log.filter((l) => l.method === "PUT").length;
  abortOnGet = true;
  expect(await codeOf(device.write(add("never"), cancel.signal))).toBe("fault");
  expect(server.log.filter((l) => l.method === "PUT").length).toBe(before);
  abortOnGet = false;
  expect(await device.read(titles)).toEqual([]);
});

test("two calls at once are both saved", async () => {
  const r = await rig();
  const [a, b] = await Promise.all([r.device.write(add("a")), r.device.write(add("b"))]);
  expect([a.sync.sync, b.sync.sync]).toEqual(["saved", "saved"]);
  expect(await r.device.read(titles)).toEqual(["a", "b"]);
});

test("a newer schema, a broken envelope, a board that is not one and a deleted board each have their error", async () => {
  const newer = await rig();
  const doc = { schemaVersion: 4, projects: [], tasks: [], purged: [] } as never;
  newer.server.rollback(
    newer.keys.boardId,
    await sealBoard({ doc, dek: newer.keys.dek, boardId: newer.keys.boardId, ver: 9 }),
  );
  expect(await codeOf(newer.device.read(titles))).toBe("update");

  const broken = await rig();
  const env = broken.server.board(broken.keys.boardId)!;
  broken.server.rollback(broken.keys.boardId, { ...env, ver: env.ver + 1 });
  expect(await codeOf(broken.device.read(titles))).toBe("integrity");

  const unreadable = await rig();
  const notABoard = { schemaVersion: 3, projects: "none" } as never;
  unreadable.server.rollback(
    unreadable.keys.boardId,
    await sealBoard({
      doc: notABoard,
      dek: unreadable.keys.dek,
      boardId: unreadable.keys.boardId,
      ver: 9,
    }),
  );
  expect(await codeOf(unreadable.device.read(titles))).toBe("unreadable");

  const gone = await rig();
  await gone.device.read(titles);
  gone.server.drop(gone.keys.boardId);
  expect(await codeOf(gone.device.read(titles))).toBe("gone");
});

test("a join that cannot reach the server is offline, and the next call joins", async () => {
  const r = await rig();
  r.browser.port.add("there");
  await r.tab.engine.start();
  r.server.failNext(1, "network", null, "GET");
  expect(await codeOf(r.device.read(titles))).toBe("offline");
  expect(await r.device.read(titles)).toEqual(["there"]);
});

test("a kit with no board is noBoard, and a later call finds the board once it exists", async () => {
  const server = createFakeServer();
  const secret = await testSecret(1);
  const lonely = createDevice({
    secret: new Uint8Array(secret),
    request: server.request,
    log: () => undefined,
  });
  expect(await codeOf(lonely.read(titles))).toBe("noBoard");
  expect(await codeOf(lonely.read(titles))).toBe("noBoard");
  // The owner turns sync on in the web app: the same kit now has a board.
  await seedDevice(newDevice(), server, secret, { create: true });
  expect(await lonely.read(titles)).toEqual([]);
});

test("a clock a day off is refused", async () => {
  const r = await rig();
  await r.device.read(titles);
  r.server.setSkew(2 * 24 * 60 * 60 * 1000);
  expect(await codeOf(r.device.write(add("never")))).toBe("clock");
});

// The test above is refused by the pull. Here the pull succeeds, but its answer's Date puts
// this machine two days away from the server: the write's own check refuses it.
test("a write after a pull that worked but showed a clock a day off is refused", async () => {
  const server = createFakeServer();
  const secret = await testSecret(3);
  await seedDevice(newDevice(), server, secret, { create: true });
  let skewNextGet = false;
  const device = createDevice({
    secret: new Uint8Array(secret),
    request: async (method, path, init) => {
      const r = await server.request(method, path, init);
      if (method !== "GET" || !skewNextGet) return r as never;
      skewNextGet = false;
      return { ...r, date: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toUTCString() } as never;
    },
    log: () => undefined,
    timers: fakeTimers(),
  });
  await device.read(titles); // joined
  const before = server.log.filter((l) => l.method === "PUT").length;
  skewNextGet = true;
  expect(await codeOf(device.write(add("never")))).toBe("clock");
  expect(server.log.filter((l) => l.method === "PUT").length).toBe(before);
  expect(await device.read(titles)).toEqual([]);
});

test("closing pushes a held write", async () => {
  const r = await rig();
  r.server.failNext(1, "network", null, "PUT");
  expect((await r.device.write(add("held"))).sync.sync).toBe("held");
  await r.device.close(1_000);
  const opened = await openRemote(r.server.board(r.keys.boardId), r.keys);
  expect(opened.ok && opened.doc.tasks.map((t) => t.title)).toEqual(["held"]);
});

test("log lines carry no content and no board id", async () => {
  const r = await rig();
  await r.device.write(add("secret title"));
  r.server.failNext(1, "network", null, "PUT");
  await r.device.write(add("another secret"));
  expect(r.lines.length).toBeGreaterThan(0);
  expect(r.lines.join("\n")).not.toMatch(/secret|[0-9A-HJKMNP-TV-Z]{26}/);
});

// Additions beyond the brief (the executor's rulings).

test("the kit is zeroed once the device has joined", async () => {
  const kit = new Uint8Array(await testSecret(0));
  const r = await rig({ kit });
  expect(kit.some((b) => b !== 0)).toBe(true);
  await r.device.read(titles);
  expect(kit.every((b) => b === 0)).toBe(true);
});

// The status-to-code mapping is not exported: stage each pull outcome through a request that
// fails once the device has joined. `replaced` needs the engine's own `markReplaced`, which the
// device never calls, so no pull can end there.
test.each([
  ["a 413 on the pull (paused: too-large)", new ApiError(413, "too_large"), "tooLarge"],
  ["a failure the engine does not know (paused: error)", new Error("boom"), "fault"],
])("%s is an error", async (_name, failure, code) => {
  const server = createFakeServer();
  const secret = await testSecret(2);
  await seedDevice(newDevice(), server, secret, { create: true });
  let next: unknown = null;
  const device = createDevice({
    secret: new Uint8Array(secret),
    request: async (method, path, init) => {
      if (next) throw next;
      return (await server.request(method, path, init)) as never;
    },
    log: () => undefined,
    timers: fakeTimers(),
  });
  await device.read(titles); // joined
  next = failure;
  expect(await codeOf(device.read(titles))).toBe(code);
});

// Addition (review round 1): the same three stagings as the brief's test above, but on a device
// that has joined, so the error comes from a pull and goes through the status mapping.
test("a newer schema, a broken envelope and a board that is not one are errors on a pull after a join", async () => {
  const newer = await rig();
  await newer.device.read(titles);
  const doc = { schemaVersion: 4, projects: [], tasks: [], purged: [] } as never;
  newer.server.rollback(
    newer.keys.boardId,
    await sealBoard({ doc, dek: newer.keys.dek, boardId: newer.keys.boardId, ver: 9 }),
  );
  expect(await codeOf(newer.device.read(titles))).toBe("update");

  const broken = await rig();
  await broken.device.read(titles);
  const env = broken.server.board(broken.keys.boardId)!;
  broken.server.rollback(broken.keys.boardId, { ...env, ver: env.ver + 1 });
  expect(await codeOf(broken.device.read(titles))).toBe("integrity");

  const unreadable = await rig();
  await unreadable.device.read(titles);
  const notABoard = { schemaVersion: 3, projects: "none" } as never;
  unreadable.server.rollback(
    unreadable.keys.boardId,
    await sealBoard({
      doc: notABoard,
      dek: unreadable.keys.dek,
      boardId: unreadable.keys.boardId,
      ver: 9,
    }),
  );
  expect(await codeOf(unreadable.device.read(titles))).toBe("unreadable");
});
