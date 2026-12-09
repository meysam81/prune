import { describe, expect, test } from "vitest";
import { MSG } from "./messages";
import { INBOX_ID, MAX_TIMESTAMP_MS, iso, newInbox, toDoc, type Board } from "./model";
import {
  addProject,
  addTask,
  deleteProject,
  deleteTask,
  deletedCounts,
  editTask,
  ensureInbox,
  moveTask,
  projectNameError,
  purgeDeleted,
  renameProject,
  restoreProject,
  restoreTask,
  stamp,
  uniqueName,
} from "./ops";
import { boardDocSchema } from "./schema";
import { DAY, HOUR, T0, boardOf, makeProject, makeTask } from "./test-fixtures";

function valid(b: Board): void {
  expect(boardDocSchema.safeParse(toDoc(b)).success).toBe(true);
}

const clone = (b: Board): Board => structuredClone(b);
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("stamp", () => {
  test("uses now when it is ahead, prev + 1 ms when the clock is behind", () => {
    expect(stamp(null, T0)).toBe(iso(T0));
    expect(stamp(iso(T0), T0 + HOUR)).toBe(iso(T0 + HOUR));
    expect(stamp(iso(T0), T0 - 5000)).toBe(iso(T0 + 1));
    expect(stamp(iso(T0), T0)).toBe(iso(T0 + 1));
  });

  test("never passes the last instant the schema accepts", () => {
    const last = "9999-12-31T23:59:59.999Z";
    expect(stamp(last, T0)).toBe(last);
    expect(stamp(null, MAX_TIMESTAMP_MS + 1)).toBe(last);
    expect(stamp(iso(MAX_TIMESTAMP_MS - 1), T0)).toBe(iso(MAX_TIMESTAMP_MS));
  });

  test("editing, deleting and purging a year-9999 record leaves a schema-valid board", () => {
    const last = "9999-12-31T23:59:59.999Z";
    const t = makeTask({ updatedAt: last });
    const b = boardOf([t]);
    editTask(b, t.id, { title: "x" }, T0);
    valid(b);
    deleteTask(b, t.id, T0);
    valid(b);
    purgeDeleted(b);
    valid(b);
  });
});

describe("moveTask", () => {
  test("todo to doing sets startedAt and updatedAt to now", () => {
    const t = makeTask();
    const b = boardOf([t]);
    moveTask(b, t.id, "doing", T0 + HOUR);
    const r = b.tasks.get(t.id)!;
    expect(r.status).toBe("doing");
    expect(r.startedAt).toBe(iso(T0 + HOUR));
    expect(r.updatedAt).toBe(iso(T0 + HOUR));
    valid(b);
  });

  test("doing to done sets completedAt; done to todo clears it and keeps startedAt", () => {
    const t = makeTask({ status: "doing", startedAt: iso(T0 + HOUR), updatedAt: iso(T0 + HOUR) });
    const b = boardOf([t]);
    moveTask(b, t.id, "done", T0 + 2 * HOUR);
    expect(b.tasks.get(t.id)!.completedAt).toBe(iso(T0 + 2 * HOUR));
    valid(b);
    moveTask(b, t.id, "todo", T0 + 3 * HOUR);
    const r = b.tasks.get(t.id)!;
    expect(r.completedAt).toBeNull();
    expect(r.startedAt).toBe(iso(T0 + HOUR));
    valid(b);
  });

  test("doing to todo to doing keeps the first startedAt", () => {
    const t = makeTask();
    const b = boardOf([t]);
    moveTask(b, t.id, "doing", T0 + HOUR);
    moveTask(b, t.id, "todo", T0 + 2 * HOUR);
    moveTask(b, t.id, "doing", T0 + 3 * HOUR);
    expect(b.tasks.get(t.id)!.startedAt).toBe(iso(T0 + HOUR));
    valid(b);
  });

  test("a clock behind updatedAt still moves updatedAt forward and keeps completedAt >= createdAt", () => {
    const t = makeTask({ updatedAt: iso(T0 + DAY) });
    const b = boardOf([t]);
    moveTask(b, t.id, "done", T0 + DAY - 5000);
    const r = b.tasks.get(t.id)!;
    expect(r.updatedAt).toBe(iso(T0 + DAY + 1));
    expect(Date.parse(r.completedAt!)).toBeGreaterThanOrEqual(Date.parse(r.createdAt));
    valid(b);
  });

  test("a clock behind createdAt clamps startedAt and completedAt to createdAt", () => {
    const t = makeTask();
    const b = boardOf([t]);
    moveTask(b, t.id, "done", T0 - DAY);
    const r = b.tasks.get(t.id)!;
    expect(r.completedAt).toBe(iso(T0));
    expect(r.startedAt).toBeNull();
    valid(b);
    moveTask(b, t.id, "doing", T0 - DAY);
    expect(b.tasks.get(t.id)!.startedAt).toBe(iso(T0));
    valid(b);
  });

  test("a same-status move changes nothing", () => {
    const t = makeTask();
    const b = boardOf([t]);
    const before = clone(b);
    moveTask(b, t.id, "todo", T0 + HOUR);
    expect(b).toEqual(before);
    valid(b);
  });

  test("an unknown or deleted task is left alone", () => {
    const gone = makeTask({ deletedAt: iso(T0), updatedAt: iso(T0) });
    const b = boardOf([gone]);
    const before = clone(b);
    moveTask(b, "nope", "doing", T0 + HOUR);
    moveTask(b, gone.id, "doing", T0 + HOUR);
    expect(b).toEqual(before);
    valid(b);
  });
});

describe("addTask and editTask", () => {
  test("addTask trims the title and starts in todo", () => {
    const b = boardOf([]);
    addTask(b, { id: T1, projectId: INBOX_ID, title: "  Call bank ", priority: 2 }, T0 + HOUR);
    const r = b.tasks.get(T1)!;
    expect(r).toMatchObject({
      title: "Call bank",
      body: "",
      status: "todo",
      priority: 2,
      createdAt: iso(T0 + HOUR),
      updatedAt: iso(T0 + HOUR),
      startedAt: null,
      completedAt: null,
      deletedAt: null,
    });
    valid(b);
  });

  test("addTask writes due: null; editTask sets, clears and leaves it", () => {
    const b = boardOf([]);
    addTask(b, { id: T1, projectId: INBOX_ID, title: "x", priority: null }, T0);
    expect(b.tasks.get(T1)!.due).toBeNull();
    editTask(b, T1, { due: "2026-12-15" }, T0 + HOUR);
    expect(b.tasks.get(T1)).toMatchObject({ due: "2026-12-15", updatedAt: iso(T0 + HOUR) });
    editTask(b, T1, { title: "y" }, T0 + 2 * HOUR);
    expect(b.tasks.get(T1)!.due).toBe("2026-12-15");
    editTask(b, T1, { due: null }, T0 + 3 * HOUR);
    expect(b.tasks.get(T1)!.due).toBeNull();
    valid(b);
  });

  test("addTask into a project that is gone lands in Inbox", () => {
    const b = boardOf([]);
    addTask(b, { id: T1, projectId: P1, title: "x", priority: null }, T0);
    expect(b.tasks.get(T1)!.projectId).toBe(INBOX_ID);
    valid(b);
  });

  test("editTask trims the title", () => {
    const t = makeTask({ title: "Call" });
    const b = boardOf([t]);
    editTask(b, t.id, { title: "Call bank " }, T0 + HOUR);
    expect(b.tasks.get(t.id)!.title).toBe("Call bank");
    expect(b.tasks.get(t.id)!.updatedAt).toBe(iso(T0 + HOUR));
    valid(b);
  });

  test("editing a task whose project is gone sets projectId to inbox", () => {
    const t = makeTask({ projectId: P1 });
    const b = boardOf([t]);
    editTask(b, t.id, { body: "notes" }, T0 + HOUR);
    expect(b.tasks.get(t.id)!.projectId).toBe(INBOX_ID);
    valid(b);
  });

  test("editing a task whose project is deleted, or moving it there, lands in inbox", () => {
    const p = makeProject({ id: P1, deletedAt: iso(T0), updatedAt: iso(T0) });
    const t = makeTask({ projectId: P1 });
    const u = makeTask();
    const b = boardOf([t, u], [p]);
    editTask(b, t.id, { priority: 0 }, T0 + HOUR);
    editTask(b, u.id, { projectId: P1 }, T0 + HOUR);
    expect(b.tasks.get(t.id)!.projectId).toBe(INBOX_ID);
    expect(b.tasks.get(u.id)!.projectId).toBe(INBOX_ID);
    valid(b);
  });

  test("editTask can move to a live project and clear the priority", () => {
    const p = makeProject({ id: P1, name: "Work" });
    const t = makeTask({ priority: 3 });
    const b = boardOf([t], [p]);
    editTask(b, t.id, { projectId: P1, priority: null }, T0 + HOUR);
    expect(b.tasks.get(t.id)).toMatchObject({ projectId: P1, priority: null });
    valid(b);
  });

  test("editTask on an unknown or deleted task does nothing", () => {
    const gone = makeTask({ deletedAt: iso(T0) });
    const b = boardOf([gone]);
    const before = clone(b);
    editTask(b, "nope", { title: "x" }, T0 + HOUR);
    editTask(b, gone.id, { title: "x" }, T0 + HOUR);
    expect(b).toEqual(before);
  });
});

describe("deleteTask and restoreTask", () => {
  test("delete stamps deletedAt with the new updatedAt; restore clears it", () => {
    const t = makeTask();
    const b = boardOf([t]);
    deleteTask(b, t.id, T0 + HOUR);
    expect(b.tasks.get(t.id)).toMatchObject({
      deletedAt: iso(T0 + HOUR),
      updatedAt: iso(T0 + HOUR),
    });
    valid(b);
    restoreTask(b, t.id, T0 + 2 * HOUR);
    expect(b.tasks.get(t.id)).toMatchObject({ deletedAt: null, updatedAt: iso(T0 + 2 * HOUR) });
    valid(b);
  });

  test("a slow clock keeps deletedAt equal to updatedAt and past the old one", () => {
    const t = makeTask({ updatedAt: iso(T0 + DAY) });
    const b = boardOf([t]);
    deleteTask(b, t.id, T0);
    const r = b.tasks.get(t.id)!;
    expect(r.updatedAt).toBe(iso(T0 + DAY + 1));
    expect(r.deletedAt).toBe(r.updatedAt);
    valid(b);
  });

  test("restore of a live or unknown task does nothing", () => {
    const t = makeTask();
    const b = boardOf([t]);
    const before = clone(b);
    restoreTask(b, t.id, T0 + HOUR);
    restoreTask(b, "nope", T0 + HOUR);
    deleteTask(b, "nope", T0 + HOUR);
    expect(b).toEqual(before);
  });

  test("restoring a task whose project is gone puts it in inbox", () => {
    const t = makeTask({ projectId: P1, deletedAt: iso(T0) });
    const b = boardOf([t]);
    restoreTask(b, t.id, T0 + HOUR);
    expect(b.tasks.get(t.id)!.projectId).toBe(INBOX_ID);
    valid(b);
  });
});

describe("projects", () => {
  test("addProject trims the name", () => {
    const b = boardOf([]);
    addProject(b, { id: P1, name: " Work " }, T0 + HOUR);
    expect(b.projects.get(P1)).toMatchObject({
      name: "Work",
      createdAt: iso(T0 + HOUR),
      updatedAt: iso(T0 + HOUR),
      deletedAt: null,
    });
    valid(b);
  });

  test("renameProject trims, stamps, and ignores unknown or deleted projects", () => {
    const p = makeProject({ id: P1, name: "Work" });
    const d = makeProject({ id: P2, name: "Old", deletedAt: iso(T0) });
    const b = boardOf([], [p, d]);
    renameProject(b, P1, " Job ", T0 + HOUR);
    expect(b.projects.get(P1)).toMatchObject({ name: "Job", updatedAt: iso(T0 + HOUR) });
    const before = clone(b);
    renameProject(b, P2, "New", T0 + 2 * HOUR);
    renameProject(b, "nope", "New", T0 + 2 * HOUR);
    expect(b).toEqual(before);
    valid(b);
  });

  test("Inbox cannot be renamed or deleted", () => {
    const b = boardOf([]);
    expect(() => renameProject(b, INBOX_ID, "Mine", T0)).toThrow();
    expect(() => deleteProject(b, INBOX_ID, T0)).toThrow();
  });

  test("deleteProject moves its 2 live tasks, not the deleted one, to Inbox", () => {
    const p = makeProject({ id: P1, name: "Work" });
    const a = makeTask({ projectId: P1 });
    const c = makeTask({ projectId: P1, status: "doing", startedAt: iso(T0) });
    const gone = makeTask({ projectId: P1, deletedAt: iso(T0) });
    const other = makeTask();
    const b = boardOf([a, c, gone, other], [p]);
    const moved = deleteProject(b, P1, T0 + HOUR);
    expect(moved.sort()).toEqual([a.id, c.id].sort());
    expect(b.tasks.get(a.id)).toMatchObject({ projectId: INBOX_ID, updatedAt: iso(T0 + HOUR) });
    expect(b.tasks.get(c.id)!.projectId).toBe(INBOX_ID);
    expect(b.tasks.get(gone.id)!.projectId).toBe(P1);
    expect(b.tasks.get(other.id)!.updatedAt).toBe(iso(T0));
    expect(b.projects.get(P1)).toMatchObject({
      deletedAt: iso(T0 + HOUR),
      updatedAt: iso(T0 + HOUR),
    });
    valid(b);
  });

  test("deleteProject on an unknown or already deleted project moves nothing", () => {
    const d = makeProject({ id: P1, deletedAt: iso(T0) });
    const b = boardOf([], [d]);
    const before = clone(b);
    expect(deleteProject(b, P1, T0 + HOUR)).toEqual([]);
    expect(deleteProject(b, "nope", T0 + HOUR)).toEqual([]);
    expect(b).toEqual(before);
  });

  test("restoreProject moves back only tasks still live in Inbox", () => {
    const p = makeProject({ id: P1, name: "Work" });
    const q = makeProject({ id: P2, name: "Home" });
    const a = makeTask({ projectId: P1 });
    const c = makeTask({ projectId: P1 });
    const b = boardOf([a, c], [p, q]);
    const moved = deleteProject(b, P1, T0 + HOUR);
    editTask(b, a.id, { projectId: P2 }, T0 + 2 * HOUR);
    restoreProject(b, P1, moved, T0 + 3 * HOUR);
    expect(b.projects.get(P1)).toMatchObject({ deletedAt: null, updatedAt: iso(T0 + 3 * HOUR) });
    expect(b.tasks.get(a.id)!.projectId).toBe(P2);
    expect(b.tasks.get(c.id)).toMatchObject({ projectId: P1, updatedAt: iso(T0 + 3 * HOUR) });
    valid(b);
  });

  test("restoreProject skips a moved task that was since deleted", () => {
    const p = makeProject({ id: P1, name: "Work" });
    const a = makeTask({ projectId: P1 });
    const b = boardOf([a], [p]);
    const moved = deleteProject(b, P1, T0 + HOUR);
    deleteTask(b, a.id, T0 + 2 * HOUR);
    restoreProject(b, P1, moved, T0 + 3 * HOUR);
    expect(b.tasks.get(a.id)!.projectId).toBe(INBOX_ID);
    valid(b);
  });

  test("restoreProject names the project Work (2) when Work is live", () => {
    const p = makeProject({ id: P1, name: "Work" });
    const b = boardOf([], [p]);
    deleteProject(b, P1, T0 + HOUR);
    addProject(b, { id: P2, name: "Work" }, T0 + 2 * HOUR);
    restoreProject(b, P1, [], T0 + 3 * HOUR);
    expect(b.projects.get(P1)!.name).toBe("Work (2)");
    expect(b.projects.get(P1)!.deletedAt).toBeNull();
    valid(b);
  });
});

describe("purgeDeleted and deletedCounts", () => {
  test("purge removes 2 deleted tasks and 1 deleted project; Inbox survives", () => {
    const live = makeTask();
    const d1 = makeTask({ deletedAt: iso(T0) });
    const d2 = makeTask({ deletedAt: iso(T0) });
    const dp = makeProject({ id: P1, deletedAt: iso(T0) });
    const lp = makeProject({ id: P2, name: "Keep" });
    const inbox = makeProject({ id: INBOX_ID, name: "Inbox", deletedAt: iso(T0) });
    const b = boardOf([live, d1, d2], [inbox, dp, lp]);
    expect(deletedCounts(b)).toEqual({ tasks: 2, projects: 1 });
    expect(purgeDeleted(b)).toEqual({ tasks: 2, projects: 1 });
    expect([...b.tasks.keys()]).toEqual([live.id]);
    expect([...b.projects.keys()].sort()).toEqual([INBOX_ID, P2].sort());
    expect(deletedCounts(b)).toEqual({ tasks: 0, projects: 0 });
    valid(b);
  });

  test("purgeDeleted records every purged id", () => {
    const t = makeTask({ updatedAt: iso(T0 + 1000), deletedAt: iso(T0 + 1000) });
    const p = makeProject({ id: P1, updatedAt: iso(T0 + 2000), deletedAt: iso(T0 + 2000) });
    const live = makeTask();
    const inbox = makeProject({ id: INBOX_ID, name: "Inbox", deletedAt: iso(T0) });
    const b = boardOf([t, live], [inbox, p]);
    purgeDeleted(b);
    expect([...b.purged]).toEqual([
      [t.id, t.updatedAt],
      [P1, p.updatedAt],
    ]);
    expect(b.purged.has(live.id)).toBe(false);
    expect(b.purged.has(INBOX_ID)).toBe(false);
    valid(b);
  });

  test("the entry is the tombstone's own updatedAt whatever the clock", () => {
    const t = makeTask({ updatedAt: iso(T0 + HOUR), deletedAt: iso(T0 + HOUR) });
    const b = boardOf([t]);
    purgeDeleted(b);
    expect(b.purged.get(t.id)).toBe(t.updatedAt);
  });

  test("a second purge changes nothing", () => {
    const b = boardOf([makeTask({ deletedAt: iso(T0) }), makeTask()]);
    purgeDeleted(b);
    const before = clone(b);
    expect(purgeDeleted(b)).toEqual({ tasks: 0, projects: 0 });
    expect(b).toEqual(before);
  });
});

describe("names", () => {
  const work = makeProject({ id: P1, name: "Work" });

  test("projectNameError", () => {
    const b = boardOf([], [work, makeProject({ id: P2, name: "Old", deletedAt: iso(T0) })]);
    expect(projectNameError(b, "")).toBe(MSG.nameEmpty);
    expect(projectNameError(b, "  ")).toBe(MSG.nameEmpty);
    expect(projectNameError(b, "x".repeat(61))).toBe(MSG.nameTooLong);
    expect(projectNameError(b, "x".repeat(60))).toBeNull();
    expect(projectNameError(b, " x ".repeat(1))).toBeNull();
    expect(projectNameError(b, "work")).toBe(MSG.nameTaken);
    expect(projectNameError(b, "Work", P1)).toBeNull();
    expect(projectNameError(b, "old")).toBeNull();
    expect(projectNameError(b, "inbox")).toBe(MSG.nameTaken);
    expect(projectNameError(b, "Fresh")).toBeNull();
  });

  test("uniqueName counts up past live names, case-insensitively", () => {
    const b = boardOf(
      [],
      [
        work,
        makeProject({ id: P2, name: "work (2)" }),
        makeProject({ name: "Gone", deletedAt: iso(T0) }),
      ],
    );
    expect(uniqueName(b, "Work")).toBe("Work (3)");
    expect(uniqueName(b, "Work", P1)).toBe("Work");
    expect(uniqueName(b, "Gone")).toBe("Gone");
    expect(uniqueName(b, " Free ")).toBe("Free");
  });

  test("uniqueName stays within the length limit", () => {
    const long = "x".repeat(60);
    const b = boardOf([], [makeProject({ id: P1, name: long })]);
    const n = uniqueName(b, long);
    expect(n.length).toBeLessThanOrEqual(60);
    expect(n.endsWith(" (2)")).toBe(true);
    expect(projectNameError(b, n)).toBeNull();
  });
});

describe("ensureInbox", () => {
  test("adds Inbox to a board without one", () => {
    const b: Board = { projects: new Map(), tasks: new Map(), purged: new Map() };
    ensureInbox(b, T0);
    expect(b.projects.get(INBOX_ID)).toEqual(newInbox());
    valid(b);
  });

  test("revives a deleted Inbox and leaves a live one alone", () => {
    const b = boardOf([], [makeProject({ id: INBOX_ID, name: "Inbox", deletedAt: iso(T0) })]);
    ensureInbox(b, T0 + HOUR);
    expect(b.projects.get(INBOX_ID)).toMatchObject({ deletedAt: null, updatedAt: iso(T0 + HOUR) });
    valid(b);
    const before = clone(b);
    ensureInbox(b, T0 + 2 * HOUR);
    expect(b).toEqual(before);
  });
});
