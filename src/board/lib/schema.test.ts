import { describe, expect, test } from "vitest";
import {
  DEFAULT_PREFS,
  INBOX_ID,
  iso,
  toBoard,
  toDoc,
  type BoardDoc,
  SCHEMA_VERSION,
} from "./model";
import { parseBoardDoc, parsePrefs, salvageBoardDoc, taskSchema } from "./schema";
import { DAY, HOUR, T0, makeProject, makeTask } from "./test-fixtures";

function validDoc(): BoardDoc {
  const proj = makeProject({ name: "Work" });
  return {
    schemaVersion: SCHEMA_VERSION,
    projects: [makeProject({ id: INBOX_ID, name: "Inbox" }), proj],
    tasks: [
      makeTask({ projectId: proj.id, status: "todo" }),
      makeTask({ status: "doing", startedAt: iso(T0 + HOUR), updatedAt: iso(T0 + HOUR) }),
      makeTask({
        status: "done",
        startedAt: iso(T0 + HOUR),
        completedAt: iso(T0 + DAY),
        updatedAt: iso(T0 + DAY),
        priority: 3,
      }),
    ],
    purged: [],
  };
}

function withTask(patch: Record<string, unknown>): unknown {
  const d = validDoc();
  d.tasks[0] = { ...d.tasks[0]!, ...patch } as never;
  return d;
}

describe("parseBoardDoc", () => {
  test("accepts inbox, a project and tasks in every status", () => {
    const d = validDoc();
    expect(parseBoardDoc(d)).toEqual(d);
  });

  test.each([
    ["todo with completedAt", { completedAt: iso(T0) }],
    ["done without completedAt", { status: "done", completedAt: null }],
    ["updatedAt before createdAt", { updatedAt: iso(T0 - 1) }],
    ["startedAt before createdAt", { startedAt: iso(T0 - 1) }],
    ["task id __proto__", { id: "__proto__" }],
    ["timestamp without milliseconds", { createdAt: "2026-12-07T10:00:00Z" }],
    ["impossible date", { createdAt: "2026-02-30T00:00:00.000Z" }],
    ["empty title", { title: "" }],
    ["title with leading space", { title: " x" }],
    ["title of 201 characters", { title: "x".repeat(201) }],
    ["body of 10001 characters", { body: "x".repeat(10_001) }],
    ["priority 6", { priority: 6 }],
    ["unknown key color", { color: "red" }],
  ])("rejects %s", (_name, patch) => {
    expect(parseBoardDoc(withTask(patch))).toBeNull();
  });

  test("rejects two tasks with one id", () => {
    const d = validDoc();
    d.tasks[1] = { ...d.tasks[1]!, id: d.tasks[0]!.id };
    expect(parseBoardDoc(d)).toBeNull();
  });

  test("rejects project id __proto__", () => {
    const d = validDoc();
    d.projects[1] = { ...d.projects[1]!, id: "__proto__" };
    expect(parseBoardDoc(d)).toBeNull();
  });

  test("rejects an unknown key on the doc", () => {
    expect(parseBoardDoc({ ...validDoc(), app: "prune" })).toBeNull();
  });

  test("keeps a task whose project does not exist", () => {
    const d = validDoc();
    d.tasks[0] = { ...d.tasks[0]!, projectId: crypto.randomUUID() };
    expect(parseBoardDoc(d)).toEqual(d);
  });
});

describe("due", () => {
  test("a task needs due", () => {
    const { due: _due, ...without } = makeTask();
    expect(taskSchema.safeParse(without).success).toBe(false);
  });
  test.each([null, "2026-12-15", "0001-01-01", "9999-12-31"])("%j is valid", (due) => {
    expect(parseBoardDoc(withTask({ due }))).not.toBeNull();
  });
  test.each(["0000-01-01", "2026-02-30", "275760-09-13", "2026-12-15T00:00", "20261215", 5])(
    "%j is refused",
    (due) => {
      expect(parseBoardDoc(withTask({ due }))).toBeNull();
    },
  );
  test("the task shape and SCHEMA_VERSION move together", () => {
    expect([SCHEMA_VERSION, Object.keys(taskSchema.shape).sort()]).toEqual([
      3,
      [
        "body",
        "completedAt",
        "createdAt",
        "deletedAt",
        "due",
        "id",
        "priority",
        "projectId",
        "startedAt",
        "status",
        "title",
        "updatedAt",
      ],
    ]);
  });
});

describe("salvageBoardDoc", () => {
  test("keeps the valid task and counts the invalid one", () => {
    const good = makeTask();
    const bad = makeTask({ title: "" });
    const r = salvageBoardDoc({ ...validDoc(), tasks: [good, bad] });
    expect(r?.dropped).toBe(1);
    expect(r?.doc.tasks).toEqual([good]);
    expect(r?.doc.projects).toHaveLength(2);
  });

  test("keeps the first of duplicate ids and drops the rest", () => {
    const a = makeTask({ title: "first" });
    const dup = makeTask({ id: a.id, title: "second" });
    const r = salvageBoardDoc({ ...validDoc(), tasks: [a, dup] });
    expect(r?.doc.tasks).toEqual([a]);
    expect(r?.dropped).toBe(1);
  });

  test("drops invalid projects", () => {
    const r = salvageBoardDoc({ ...validDoc(), projects: [makeProject({ name: "" })] });
    expect(r?.doc.projects).toEqual([]);
    expect(r?.dropped).toBe(1);
  });

  test("keeps a task that names a missing project", () => {
    const t = makeTask({ projectId: crypto.randomUUID() });
    expect(salvageBoardDoc({ ...validDoc(), tasks: [t] })?.doc.tasks).toEqual([t]);
  });

  test.each([
    [42],
    [null],
    [[]],
    [{}],
    [{ schemaVersion: 1, projects: [] }],
    [{ schemaVersion: 1, projects: {}, tasks: [] }],
  ])("returns null for %j", (v) => {
    expect(salvageBoardDoc(v)).toBeNull();
  });

  test("reports no drops for a valid doc", () => {
    const d = validDoc();
    expect(salvageBoardDoc(d)).toEqual({ doc: d, dropped: 0 });
  });
});

describe("parsePrefs", () => {
  test("falls back to defaults for junk", () => {
    expect(parsePrefs("x")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
  });

  test("keeps valid fields and resets invalid ones", () => {
    expect(parsePrefs({ view: "all", hideDone: true, lastExportAt: 5 })).toEqual({
      ...DEFAULT_PREFS,
      hideDone: true,
      lastExportAt: null,
    });
  });
});

describe("reminder prefs", () => {
  test("stored prefs without the new keys get their defaults", () => {
    expect(parsePrefs({ view: "all", hideDone: true })).toMatchObject({
      hideDone: true,
      remind: false,
      remindedOn: null,
    });
  });
  test.each(["tomorrow", "2026-02-30", 5])("remindedOn %j falls back to null", (v) => {
    expect(parsePrefs({ remindedOn: v }).remindedOn).toBeNull();
  });
  test("a valid date and remind true are kept", () => {
    expect(parsePrefs({ remindedOn: "2026-12-15", remind: true })).toMatchObject({
      remindedOn: "2026-12-15",
      remind: true,
    });
  });
});

describe("toBoard / toDoc", () => {
  test("round-trips a valid doc in the same order, deterministically", () => {
    const d = validDoc();
    expect(toDoc(toBoard(d))).toEqual(d);
    expect(JSON.stringify(toDoc(toBoard(d)))).toBe(JSON.stringify(toDoc(toBoard(d))));
  });
});

describe("purge entries", () => {
  const E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const entry = { id: E, at: iso(T0 + HOUR) };

  test("a valid entry parses", () => {
    expect(parseBoardDoc({ ...validDoc(), purged: [entry] })?.purged).toEqual([entry]);
  });

  test.each([
    ["duplicate ids", [entry, { ...entry, at: iso(T0 + DAY) }]],
    ["the Inbox id", [{ id: INBOX_ID, at: iso(T0) }]],
    ["a bad timestamp", [{ id: E, at: "yesterday" }]],
    ["an extra key", [{ ...entry, extra: 1 }]],
  ])("rejects %s", (_, purged) => {
    expect(parseBoardDoc({ ...validDoc(), purged })).toBeNull();
  });

  test("salvage keeps a valid entry and drops a malformed one", () => {
    const bad = { id: INBOX_ID, at: iso(T0) };
    const r = salvageBoardDoc({ ...validDoc(), purged: [entry, bad] });
    expect(r?.doc.purged).toEqual([entry]);
    expect(r?.dropped).toBe(1);
  });
});
