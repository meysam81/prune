import { describe, expect, test, vi } from "vitest";
import { boardOf, makeTask } from "../../board/lib/test-fixtures";
import { toDoc } from "../../board/lib/model";
import { ApiError, createRequest, type RequestFn } from "../../lib/api";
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
    const first = t.server.board(t.keys.boardId)!;
    expect(await t.transport.get({ ver: 1, n: first.n })).toEqual({ kind: "notModified" });
    // The same version with another nonce is another document: 200, not 304.
    expect(await t.transport.get({ ver: 1, n: "AAAAAAAAAAAAAAAA" })).toMatchObject({ kind: "ok" });
    expect(await t.transport.get({ ver: 2, n: first.n })).toMatchObject({ kind: "ok" });
    expect(await t.transport.put({ baseVer: 1, envelope: await t.env(2) })).toEqual({
      kind: "ok",
      created: false,
    });
    const stale = await t.transport.put({ baseVer: 1, envelope: await t.env(3) });
    expect(stale).toMatchObject({ kind: "conflict", board: { ver: 2 } });
    // Only a create race (baseVer 0 against an existing board) comes without the board.
    t.server.omitConflictBoard(true);
    expect(await t.transport.put({ baseVer: 1, envelope: await t.env(3) })).toMatchObject({
      kind: "conflict",
      board: { ver: 2 },
    });
    expect(await t.transport.put({ baseVer: 0, envelope: await t.env(3), altcha: "p2" })).toEqual({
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

describe("transport over the real request()", () => {
  test("a PUT carries Content-Type: application/json; a GET and a DELETE carry none", async () => {
    const seen: { method: string; contentType: string | null; ifNoneMatch: string | null }[] = [];
    // ky hands fetch a ready-made Request.
    const stub = (async (req: Request) => {
      seen.push({
        method: req.method,
        contentType: req.headers.get("content-type"),
        ifNoneMatch: req.headers.get("if-none-match"),
      });
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      if (req.method === "PUT") return Response.json({ ver: 1 }, { status: 201 });
      return new Response(null, { status: 304, headers: { ETag: '"1"' } });
    }) as unknown as typeof fetch;
    const keys = await deriveBoardKeys(seq(16, 0));
    const t = createBoardTransport({
      request: createRequest("http://api.test", { fetch: stub }),
      clock: createClock(),
      keys,
    });
    const env = await sealBoard({ doc, dek: keys.dek, boardId: keys.boardId, ver: 1 });
    await t.put({ baseVer: 0, envelope: env, altcha: "p" });
    await t.get({ ver: 1, n: "AbC_-0123456789a" });
    await t.get(null);
    await t.delete();
    expect(seen).toEqual([
      { method: "PUT", contentType: "application/json", ifNoneMatch: null },
      { method: "GET", contentType: null, ifNoneMatch: '"1.AbC_-0123456789a"' },
      { method: "GET", contentType: null, ifNoneMatch: null },
      { method: "DELETE", contentType: null, ifNoneMatch: null },
    ]);
  });

  test('the validator is "<ver>.<n>" of the last server envelope', async () => {
    const sent: (string | undefined)[] = [];
    const keys = await deriveBoardKeys(seq(16, 0));
    const env = await sealBoard({ doc, dek: keys.dek, boardId: keys.boardId, ver: 7 });
    const request = (async (_m: string, _p: string, init?: Parameters<RequestFn>[2]) => {
      sent.push(init?.headers?.["If-None-Match"]);
      return { status: 200, data: env, etag: null, date: null };
    }) as unknown as RequestFn;
    const t = createBoardTransport({ request, clock: createClock(), keys });
    await t.get({ ver: env.ver, n: env.n });
    expect(sent).toEqual([`"7.${env.n}"`]);
  });
});
