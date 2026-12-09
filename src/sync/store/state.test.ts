import { expect, test } from "vitest";
import { toDoc } from "../../board/lib/model";
import { boardOf, makeTask } from "../../board/lib/test-fixtures";
import { nextState } from "./state";
import type { BoardState } from "./types";

const doc = toDoc(boardOf([makeTask({ title: "a", body: "" })]));
const st = (
  maxSeenVer: number,
  lastServerVer: number,
  lastServerDoc = null,
  lastServerNonce: string | null = null,
): BoardState => ({
  maxSeenVer,
  lastServerVer,
  lastServerDoc,
  lastServerNonce,
});

test("an unknown board stores what it is given", () => {
  expect(nextState(null, st(4, 4, doc as never))).toEqual(st(4, 4, doc as never));
});

test("maxSeenVer is the larger of stored and given and never goes down", () => {
  expect(nextState(st(5, 5), st(3, 3)).maxSeenVer).toBe(5);
  expect(nextState(st(3, 3), st(9, 9)).maxSeenVer).toBe(9);
});

test("the server snapshot is always the given one", () => {
  const out = nextState(st(5, 5, doc as never), st(3, 2));
  expect(out).toEqual(st(5, 2, null));
});

test("the server nonce is always the given one, like the snapshot it belongs to", () => {
  expect(nextState(st(5, 5, null, "old"), st(3, 2, null, "new")).lastServerNonce).toBe("new");
  expect(nextState(st(5, 5, null, "old"), st(3, 2, null, null)).lastServerNonce).toBeNull();
});

test("the inputs are not mutated", () => {
  const stored = st(5, 5);
  const given = st(3, 3);
  nextState(stored, given);
  expect(stored).toEqual(st(5, 5));
  expect(given).toEqual(st(3, 3));
});
