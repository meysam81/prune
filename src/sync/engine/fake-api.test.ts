import { describe, expect, test } from "vitest";
import { boardOf } from "../../board/lib/test-fixtures";
import { toDoc } from "../../board/lib/model";
import { ApiError, type RequestFn } from "../../lib/api";
import { createClock } from "../clock";
import { b64u } from "../crypto/bytes";
import { sealBoard, type Envelope } from "../crypto/envelope";
import { deriveBoardKeys } from "../crypto/keys";
import { signRequest } from "../crypto/sign";
import { seq } from "../crypto/test-helpers";
import { createFakeServer } from "./fake-api";
import { createBoardTransport } from "./transport";

async function setup() {
  const keys = await deriveBoardKeys(seq(16, 0));
  const server = createFakeServer();
  const transport = createBoardTransport({ request: server.request, clock: createClock(), keys });
  const env = (ver: number) =>
    sealBoard({ doc: toDoc(boardOf([])), dek: keys.dek, boardId: keys.boardId, ver });
  return { keys, server, transport, env };
}

/** A signed PUT with a hand-made body, as a buggy client would send it. */
async function rawPut(t: Awaited<ReturnType<typeof setup>>, body: unknown, create = false) {
  const text = JSON.stringify(body);
  const Authorization = await signRequest({
    method: "PUT",
    boardId: t.keys.boardId,
    signKey: t.keys.signKey,
    t: Math.floor(Date.now() / 1000),
    body: text,
    ...(create ? { publicKey: new Uint8Array(t.keys.publicKey) } : {}),
  });
  const request: RequestFn = t.server.request;
  return request("PUT", "/board", { body: text, headers: { Authorization } });
}
const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof ApiError ? `${e.status} ${e.code}` : String(e)),
  );

describe("the fake validates what plan 03 validates", () => {
  test("baseVer must be a non-negative safe integer; the envelope must be canonical", async () => {
    const t = await setup();
    const good = await t.env(1);
    await t.transport.put({ baseVer: 0, envelope: good, altcha: "a" });
    const next = await t.env(2);
    for (const baseVer of [-1, 1.5, 2 ** 53, "1"]) {
      expect(await code(rawPut(t, { baseVer, envelope: next })), String(baseVer)).toBe(
        "400 invalid",
      );
    }
    const bad: [string, Envelope][] = [
      ["v", { ...next, v: 2 as unknown as 1 }],
      ["short nonce", { ...next, n: b64u(new Uint8Array(11)) }],
      ["padded nonce", { ...next, n: `${next.n}=` }],
      ["a character outside the alphabet", { ...next, n: `+${next.n.slice(1)}` }],
      ["short ct", { ...next, ct: b64u(new Uint8Array(15)) }],
    ];
    for (const [name, envelope] of bad) {
      expect(await code(rawPut(t, { baseVer: 1, envelope })), name).toBe("400 invalid");
    }
    expect(
      await code(
        rawPut(t, { baseVer: 1, envelope: { ...next, ct: b64u(new Uint8Array(512 * 1024 + 17)) } }),
      ),
    ).toBe("413 too_large");
    expect(await code(rawPut(t, { baseVer: 1, envelope: next }))).toBe("ok");
  });

  test("an update finds its row gone: 404, injected", async () => {
    const t = await setup();
    await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "a" });
    t.server.vanishOnNextUpdate();
    expect(await code(t.transport.put({ baseVer: 1, envelope: await t.env(2) }))).toBe(
      "404 not_found",
    );
    expect(t.server.board(t.keys.boardId)).toBeUndefined();
  });

  test("a create race against another key: 409 without a board, then 401 on the signed GET", async () => {
    const t = await setup();
    t.server.raceNextCreateWithOtherKey();
    expect(await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "a" })).toEqual({
      kind: "conflict",
      board: null,
    });
    expect(await code(t.transport.get(null))).toBe("401 unauthorized");
  });

  test("failNext can target one method and counts down once per failure", async () => {
    const t = await setup();
    await t.transport.put({ baseVer: 0, envelope: await t.env(1), altcha: "a" });
    t.server.failNext(2, "network", null, "PUT");
    expect(await t.transport.get(null)).toMatchObject({ kind: "ok" });
    expect(await code(t.transport.put({ baseVer: 1, envelope: await t.env(2) }))).toBe("0 network");
    expect(await code(t.transport.put({ baseVer: 1, envelope: await t.env(2) }))).toBe("0 network");
    expect(await t.transport.put({ baseVer: 1, envelope: await t.env(2) })).toEqual({
      kind: "ok",
      created: false,
    });
  });
});
