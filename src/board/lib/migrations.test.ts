import { describe, expect, test } from "vitest";
import { KEYS, backupKey, listDamaged } from "./kv";
import { MIGRATIONS, migrateDoc } from "./migrations";
import { INBOX_ID, SCHEMA_VERSION } from "./model";
import { loadBoard } from "./storage";
import { T0, makeProject, makeTask, memoryKV } from "./test-fixtures";

const v2task = (over: object = {}) => {
  const { due: _due, ...t } = makeTask(over);
  return t;
};

describe("MIGRATIONS[2]", () => {
  test("sets due: null on every task, done and deleted ones included", () => {
    const tasks = [
      v2task(),
      v2task({ status: "done", completedAt: makeTask().createdAt }),
      v2task({ deletedAt: makeTask().createdAt }),
    ];
    const out = MIGRATIONS[2]!({ schemaVersion: 2, projects: [], tasks, purged: [] }) as {
      schemaVersion: number;
      tasks: { due: unknown }[];
    };
    expect(out.schemaVersion).toBe(3);
    expect(out.tasks.map((t) => t.due)).toEqual([null, null, null]);
  });

  test("migrateDoc reaches the current version from 1", () => {
    const out = migrateDoc({ schemaVersion: 1, projects: [], tasks: [v2task()] }, 1) as {
      schemaVersion: number;
      purged: unknown[];
      tasks: { due: unknown }[];
    };
    expect(out.schemaVersion).toBe(SCHEMA_VERSION);
    expect(out.purged).toEqual([]);
    expect(out.tasks[0]!.due).toBeNull();
  });

  test.each([
    ["tasks that is not an array", { tasks: "no" }],
    ["a task that is not an object", { tasks: [5, null, [], "x"] }],
  ])("does not throw for %s", (_, doc) => {
    expect(() => MIGRATIONS[2]!({ schemaVersion: 2, ...doc })).not.toThrow();
  });
});

describe("loadBoard of a v2 document", () => {
  test("backs up v2 first, then stores a v3 board with due: null; nothing set aside", () => {
    const kv = memoryKV();
    const raw = JSON.stringify({
      schemaVersion: 2,
      projects: [makeProject({ id: INBOX_ID, name: "Inbox" })],
      tasks: [v2task({ title: "kept" })],
      purged: [],
    });
    kv.set(KEYS.board, raw);
    const r = loadBoard(kv, T0 + 1000);
    expect(r).toMatchObject({ kind: "ok", salvaged: 0 });
    expect(kv.get(backupKey(2))).toBe(raw);
    const stored = JSON.parse(kv.get(KEYS.board)!);
    expect(stored.schemaVersion).toBe(3);
    expect(stored.tasks.map((t: { due: unknown }) => t.due)).toEqual([null]);
    expect(listDamaged(kv)).toEqual([]);
  });
});
