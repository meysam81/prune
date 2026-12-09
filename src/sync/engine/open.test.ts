import { describe, expect, test } from "vitest";
import { boardOf, makeTask } from "../../board/lib/test-fixtures";
import { SCHEMA_VERSION, toDoc, type BoardDoc } from "../../board/lib/model";
import { b64u, unb64u } from "../crypto/bytes";
import { sealBoard } from "../crypto/envelope";
import { deriveBoardKeys } from "../crypto/keys";
import { seq } from "../crypto/test-helpers";
import { openRemote } from "./open";

const keys = deriveBoardKeys(seq(16));
const good = toDoc(boardOf([makeTask({ title: "hello" })]));
const seal = async (doc: unknown, ver = 1) => {
  const k = await keys;
  return sealBoard({ doc: doc as BoardDoc, dek: k.dek, boardId: k.boardId, ver });
};

describe("openRemote", () => {
  test("a good envelope opens", async () => {
    const r = await openRemote(await seal(good), await keys);
    expect(r).toEqual({ ok: true, doc: good });
  });

  test("a wrong board id, a flipped byte and a malformed envelope are integrity", async () => {
    const k = await keys;
    const env = await seal(good);
    expect(await openRemote(env, { ...k, boardId: "0".repeat(26) })).toEqual({
      ok: false,
      reason: "integrity",
    });
    const ct = unb64u(env.ct);
    ct[0] ^= 1;
    expect(await openRemote({ ...env, ct: b64u(ct) }, k)).toEqual({
      ok: false,
      reason: "integrity",
    });
    expect(await openRemote({ nope: true }, k)).toEqual({ ok: false, reason: "integrity" });
  });

  test("a newer schemaVersion asks for an update without consulting the schema", async () => {
    expect(
      await openRemote(await seal({ schemaVersion: SCHEMA_VERSION + 1, junk: 1 }), await keys),
    ).toEqual({
      ok: false,
      reason: "update",
    });
  });

  test("schemaVersion 1 migrates", async () => {
    const { purged: _purged, ...v1 } = good;
    const r = await openRemote(await seal({ ...v1, schemaVersion: 1 }), await keys);
    expect(r).toEqual({ ok: true, doc: good });
  });

  test("schemaVersion 2 migrates: every task opens with due: null", async () => {
    const v2 = {
      ...good,
      schemaVersion: 2,
      tasks: good.tasks.map(({ due: _due, ...t }) => t),
    };
    const r = await openRemote(await seal(v2), await keys);
    expect(r).toEqual({ ok: true, doc: good });
  });

  test("an invalid task, a non-object and a __proto__ plaintext are unreadable", async () => {
    const k = await keys;
    const bad = { ...good, tasks: [{ ...good.tasks[0], title: "" }] };
    expect(await openRemote(await seal(bad), k)).toEqual({ ok: false, reason: "unreadable" });
    expect(await openRemote(await seal([1, 2]), k)).toEqual({ ok: false, reason: "unreadable" });
    const evil = JSON.parse('{"__proto__": {"polluted": 1}, "schemaVersion": 2}');
    expect(await openRemote(await seal(evil), k)).toEqual({ ok: false, reason: "unreadable" });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
