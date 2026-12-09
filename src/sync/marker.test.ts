import { describe, expect, test } from "vitest";
import { KEYS, type KV } from "../board/lib/kv";
import { clearHold, holdUntil, setHold } from "./hold";
import { clearMarker, readMarker, writeMarker } from "./marker";

function mapKV(over: Partial<KV> = {}): KV {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
    keys: () => [...m.keys()],
    ...over,
  };
}

const ID = "F0E48QNTG6MN1BRCVDQRVQX86M";

describe("marker", () => {
  test("write then read round trips; clear removes it", () => {
    const kv = mapKV();
    expect(readMarker(kv)).toBeNull();
    writeMarker(kv, { v: 1, boardId: ID, state: "on" });
    expect(readMarker(kv)).toEqual({ v: 1, boardId: ID, state: "on" });
    clearMarker(kv);
    expect(readMarker(kv)).toBeNull();
  });

  test.each([
    ["garbage", "{nope"],
    ["not an object", "5"],
    ["a wrong v", JSON.stringify({ v: 2, boardId: ID, state: "on" })],
    ["a bad boardId", JSON.stringify({ v: 1, boardId: "abc", state: "on" })],
    ["a wrong state", JSON.stringify({ v: 1, boardId: ID, state: "off" })],
    ["a missing boardId", JSON.stringify({ v: 1, state: "on" })],
  ])("%s reads as null", (_, raw) => {
    const kv = mapKV();
    kv.set(KEYS.sync, raw);
    expect(readMarker(kv)).toBeNull();
  });
});

describe("import hold", () => {
  test("0 when unset or not a finite number", () => {
    const kv = mapKV();
    expect(holdUntil(kv)).toBe(0);
    kv.set(KEYS.pushHold, "soon");
    expect(holdUntil(kv)).toBe(0);
    kv.set(KEYS.pushHold, "Infinity");
    expect(holdUntil(kv)).toBe(0);
  });

  test("set, read and clear round trip", () => {
    const kv = mapKV();
    const at = Date.now() + 5_000;
    setHold(kv, at);
    expect(holdUntil(kv)).toBe(at);
    clearHold(kv);
    expect(holdUntil(kv)).toBe(0);
  });

  test("a hold further out than any import sets is ignored (a clock that was wrong then)", () => {
    const kv = mapKV();
    setHold(kv, 1_000 + 12_000);
    expect(holdUntil(kv, 1_000)).toBe(13_000);
    setHold(kv, 1_000 + 12_001);
    expect(holdUntil(kv, 1_000)).toBe(0);
    setHold(kv, 1e15);
    expect(holdUntil(kv, Date.now())).toBe(0);
  });

  test("a storage that throws never makes set, clear or read throw", () => {
    const boom = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const kv = mapKV({ set: boom, remove: boom, get: boom });
    expect(() => setHold(kv, 1)).not.toThrow();
    expect(() => clearHold(kv)).not.toThrow();
    expect(holdUntil(kv)).toBe(0);
  });
});
