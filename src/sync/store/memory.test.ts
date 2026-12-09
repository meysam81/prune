import { expect, test } from "vitest";
import { deriveBoardKeys } from "../crypto/keys";
import { seq } from "../crypto/test-helpers";
import { memoryStore } from "./memory";
import type { BoardState, StoredKeys } from "./types";

const state = (maxSeenVer: number, lastServerVer: number): BoardState => ({
  maxSeenVer,
  lastServerVer,
  lastServerDoc: null,
  lastServerNonce: null,
});

async function keysFor(n: number): Promise<StoredKeys> {
  const k = await deriveBoardKeys(seq(16, n));
  return { boardId: k.boardId, publicKey: k.publicKey, dek: k.dek, signKey: k.signKey };
}

test("keys round trip with real CryptoKeys", async () => {
  const store = memoryStore();
  const k = await keysFor(0);
  await store.saveKeys(k);
  const back = await store.loadKeys(k.boardId);
  expect(back?.dek).toBe(k.dek);
  expect(back?.signKey.algorithm).toEqual({ name: "Ed25519" });
  expect(await store.loadKeys("NOPE")).toBeNull();
});

test("advanceState never lowers maxSeenVer; the snapshot follows the last call", async () => {
  const store = memoryStore();
  expect(await store.loadState("B")).toBeNull();
  await store.advanceState("B", state(5, 5));
  const out = await store.advanceState("B", state(3, 2));
  expect(out).toEqual(state(5, 2));
  expect(await store.loadState("B")).toEqual(state(5, 2));
});

test("deleteBoard removes keys and state of one board only", async () => {
  const store = memoryStore();
  const a = await keysFor(0);
  const b = await keysFor(1);
  for (const k of [a, b]) {
    await store.saveKeys(k);
    await store.advanceState(k.boardId, state(1, 1));
  }
  await store.deleteBoard(a.boardId);
  expect(await store.loadKeys(a.boardId)).toBeNull();
  expect(await store.loadState(a.boardId)).toBeNull();
  expect(await store.loadKeys(b.boardId)).not.toBeNull();
  expect(await store.loadState(b.boardId)).not.toBeNull();
});

test("pending round trips and savePending(null) clears it", async () => {
  const store = memoryStore();
  expect(await store.loadPending()).toBeNull();
  const p = { kind: "rotation", oldBoardId: "A", newBoardId: "B", phase: "creating" } as const;
  await store.savePending(p);
  expect(await store.loadPending()).toEqual(p);
  await store.savePending(null);
  expect(await store.loadPending()).toBeNull();
});

test("beforeWrite throwing on the n-th write keeps earlier writes and drops later ones", async () => {
  let n = 0;
  const store = memoryStore({
    beforeWrite: () => {
      if (++n === 2) throw new Error("crash");
    },
  });
  await store.savePending({ kind: "create", boardId: "A" });
  await expect(store.advanceState("A", state(1, 1))).rejects.toThrow("crash");
  expect(await store.loadPending()).toEqual({ kind: "create", boardId: "A" });
  expect(await store.loadState("A")).toBeNull();
});
