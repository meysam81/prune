import { describe, expect, test, vi } from "vitest";
import { boardOf, makeTask } from "../../board/lib/test-fixtures";
import { toDoc } from "../../board/lib/model";
import { ApiError, type RequestFn } from "../../lib/api";
import { createClock } from "../clock";
import { sealBoard, type Envelope } from "../crypto/envelope";
import { deriveBoardKeys } from "../crypto/keys";
import { seq } from "../crypto/test-helpers";
import { createFakeServer } from "./fake-api";
import { testSecret } from "./test-support";
import { createBoardTransport } from "./transport";

const doc = toDoc(boardOf([makeTask({ title: "x" })]));

async function setup(secret = seq(16, 0)) {
  const keys = await deriveBoardKeys(secret);
  const server = createFakeServer();
  const clock = createClock();
  const calls: { method: string; init: Parameters<RequestFn>[2] }[] = [];
  const request: RequestFn = (method, path, init) => {
    calls.push({ method, init });
    return server.request(method, path, init);
  };
  const transport = createBoardTransport({ request, clock, keys });
  const env = (ver: number): Promise<Envelope> =>
    sealBoard({ doc, dek: keys.dek, boardId: keys.boardId, ver });
  return { keys, server, clock, calls, transport, env };
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
  return "no error";
};

describe("transport against the fake", () => {
  test("create, read, conditional read and stale write", async () => {
    const t = await setup();
    expect(await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "p1" })).toEqual({
      kind: "ok",
      created: true,
    });
    expect(await t.transport.get(null)).toMatchObject({ kind: "ok" });
    expect(await t.transport.get(1)).toEqual({ kind: "notModified" });
    expect(await t.transport.put({ baseVer: 1, envelope: await t.env(2) })).toEqual({
      kind: "ok",
      created: false,
    });
    const stale = await t.transport.put({ baseVer: 1, envelope: await t.env(3) });
    expect(stale).toMatchObject({ kind: "conflict", board: { ver: 2 } });
    t.server.omitConflictBoard(true);
    expect(await t.transport.put({ baseVer: 1, envelope: await t.env(3) })).toEqual({
      kind: "conflict",
      board: null,
    });
    expect(await t.transport.delete()).toBe("deleted");
    expect(await t.transport.get(null)).toEqual({ kind: "notFound" });
    expect(await t.transport.delete()).toBe("notFound");
  });

  test("k travels only on a create; Content-Type is left to request()", async () => {
    const t = await setup();
    await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "p1" });
    await t.transport.put({ baseVer: 1, envelope: await t.env(2) });
    await t.transport.get(null);
    await t.transport.delete();
    const auth = t.calls.map((c) => c.init?.headers?.Authorization ?? "");
    expect(auth.map((a) => a.includes(", k="))).toEqual([true, false, false, false]);
    expect(t.calls.map((c) => c.init?.body !== undefined)).toEqual([true, true, false, false]);
    expect(t.calls.every((c) => !("Content-Type" in (c.init?.headers ?? {})))).toBe(true);
  });

  test("another key is unauthorized", async () => {
    const t = await setup();
    await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "p1" });
    const other = await deriveBoardKeys(await testSecret(1));
    const hijack = createBoardTransport({
      request: t.server.request,
      clock: t.clock,
      keys: { ...other, boardId: t.keys.boardId },
    });
    expect(await code(hijack.get(null))).toBe("unauthorized");
  });

  test("an hour of skew is corrected with one retry; two consecutive refusals throw", async () => {
    const t = await setup();
    t.server.setSkew(3_600_000);
    expect(
      await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "p1" }),
    ).toMatchObject({ kind: "ok" });
    expect(Math.abs(t.clock.offsetMs() + 3_600_000)).toBeLessThan(5_000);
    expect(t.calls).toHaveLength(2);

    const stuck = await setup();
    const spy = vi.spyOn(stuck.clock, "learn").mockImplementation(() => {});
    stuck.server.setSkew(3_600_000);
    expect(await code(stuck.transport.get(null))).toBe("clock_skew");
    expect(stuck.calls).toHaveLength(2);
    spy.mockRestore();
  });

  test("two days of skew throws at once and the clock disagrees", async () => {
    const t = await setup();
    t.server.setSkew(2 * 86_400_000);
    expect(await code(t.transport.get(null))).toBe("clock_skew");
    expect(t.clock.disagrees()).toBe(true);
    expect(t.calls).toHaveLength(1);
  });

  test("html, full and rate failures surface as their codes", async () => {
    const t = await setup();
    t.server.failNext(1, "html");
    expect(await code(t.transport.get(null))).toBe("unreadable");
    t.server.failNext(1, "full");
    expect(await code(t.transport.get(null))).toBe("full");
    t.server.failNext(1, "rate");
    try {
      await t.transport.get(null);
    } catch (e) {
      expect(e).toMatchObject({ code: "rate_limited", retryAfter: 2 });
    }
  });
});
