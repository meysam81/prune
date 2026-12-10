import { describe, expect, test } from "vitest";
import { hasUserRecords, newBoard, toDoc, type BoardDoc } from "./model";

const task = { id: "t" } as BoardDoc["tasks"][number];

describe("hasUserRecords", () => {
  const empty = () => toDoc(newBoard());
  test("a new board holds nothing of the user's", () => {
    expect(hasUserRecords(empty())).toBe(false);
  });
  test("a task, a deleted task, a project or a purge record each count", () => {
    expect(hasUserRecords({ ...empty(), tasks: [task] })).toBe(true);
    expect(
      hasUserRecords({ ...empty(), tasks: [{ ...task, deletedAt: "2026-01-01T00:00:00.000Z" }] }),
    ).toBe(true);
    const p = { id: "p", name: "p", createdAt: "", updatedAt: "", deletedAt: null };
    expect(hasUserRecords({ ...empty(), projects: [...empty().projects, p] })).toBe(true);
    expect(
      hasUserRecords({ ...empty(), purged: [{ id: "x", at: "2026-01-01T00:00:00.000Z" }] }),
    ).toBe(true);
  });
});
