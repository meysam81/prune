import { describe, expect, test } from "vitest";
import {
  INBOX_ID,
  iso,
  toDoc,
  type BoardDoc,
  type Project,
  type Task,
  SCHEMA_VERSION,
} from "./model";
import { canonical, merge, undoMerge } from "./merge";
import { editTask } from "./ops";
import { HOUR, T0, boardOf, makeProject, makeTask } from "./test-fixtures";
import { effectiveProjectId } from "./view";

const P = "11111111-1111-4111-8111-111111111111";
const Q = "22222222-2222-4222-8222-222222222222";
const R = "33333333-3333-4333-8333-333333333333";
const X = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const Y = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const docOf = (tasks: Task[], projects: Project[] = []): BoardDoc => ({
  schemaVersion: SCHEMA_VERSION,
  projects,
  tasks,
  purged: [],
});

const NOTHING = { added: 0, updated: 0, undo: [] };

describe("canonical", () => {
  test("sorts keys, so two copies with different key order match", () => {
    const p = makeProject({ id: P, name: "Work" });
    const reordered: Project = {
      updatedAt: p.updatedAt,
      name: p.name,
      id: p.id,
      deletedAt: p.deletedAt,
      createdAt: p.createdAt,
    };
    expect(canonical(reordered)).toBe(canonical(p));
    expect(canonical(p)).toBe(
      `{"createdAt":"${p.createdAt}","deletedAt":null,"id":"${P}","name":"Work","updatedAt":"${p.updatedAt}"}`,
    );
  });
});

describe("merge", () => {
  test("adds records absent locally, projects first, counting both kinds", () => {
    const b = boardOf([]);
    const p = makeProject({ id: P, name: "Work" });
    const t = makeTask({ id: X, projectId: P });
    const r = merge(b, docOf([t], [p]));
    expect(r).toEqual({
      added: 2,
      updated: 0,
      undo: [
        { kind: "project", id: P, before: null, after: p },
        { kind: "task", id: X, before: null, after: t },
      ],
    });
    expect(b.projects.get(P)).toEqual(p);
    expect(b.tasks.get(X)).toEqual(t);
  });

  test("a newer incoming copy replaces the local one", () => {
    const local = makeTask({ id: X, title: "Old" });
    const incoming = makeTask({ id: X, title: "New", updatedAt: iso(T0 + HOUR) });
    const b = boardOf([local]);
    expect(merge(b, docOf([incoming]))).toEqual({
      added: 0,
      updated: 1,
      undo: [{ kind: "task", id: X, before: local, after: incoming }],
    });
    expect(b.tasks.get(X)).toEqual(incoming);
  });

  test("an older incoming copy leaves the local one", () => {
    const local = makeTask({ id: X, title: "New", updatedAt: iso(T0 + HOUR) });
    const b = boardOf([local]);
    expect(merge(b, docOf([makeTask({ id: X, title: "Old" })]))).toEqual(NOTHING);
    expect(b.tasks.get(X)).toEqual(local);
  });

  test("a tie between differing records resolves the same way in both directions", () => {
    const x1 = makeTask({ id: X, title: "A" });
    const x2 = makeTask({ id: X, title: "B" });
    const b1 = boardOf([x1]);
    merge(b1, docOf([x2]));
    const b2 = boardOf([x2]);
    merge(b2, docOf([x1]));
    expect(b1.tasks.get(X)).toEqual(b2.tasks.get(X));
    // The greater canonical JSON wins: "B" sorts after "A".
    expect(b1.tasks.get(X)).toEqual(x2);
  });

  test("skips the incoming Inbox, even a newer renamed one", () => {
    const b = boardOf([]);
    const inbox = makeProject({ id: INBOX_ID, name: "Stuff", updatedAt: iso(T0 + HOUR) });
    expect(merge(b, docOf([], [inbox]))).toEqual(NOTHING);
    expect(b.projects.get(INBOX_ID)?.name).toBe("Inbox");
  });

  test("renames a live incoming project whose name clashes with another live project", () => {
    const b = boardOf([], [makeProject({ id: P, name: "Work" })]);
    const work = makeProject({ id: Q, name: "Work" });
    const deleted = makeProject({ id: R, name: "Work", deletedAt: iso(T0) });
    const r = merge(b, docOf([], [work, deleted]));
    const renamed = { ...work, name: "Work (2)" };
    expect(b.projects.get(Q)).toEqual(renamed);
    expect(b.projects.get(R)?.name).toBe("Work");
    expect(r.added).toBe(2);
    expect(r.undo[0]).toEqual({ kind: "project", id: Q, before: null, after: renamed });
  });

  test("checks clashes against the final names, not a project the same file renames", () => {
    const b = boardOf([], [makeProject({ id: P, name: "Work" })]);
    const file = docOf(
      [],
      [
        makeProject({ id: Q, name: "Work" }),
        makeProject({ id: P, name: "Job", updatedAt: iso(T0 + HOUR) }),
      ],
    );
    expect(merge(b, file)).toMatchObject({ added: 1, updated: 1 });
    expect(b.projects.get(Q)?.name).toBe("Work");
    expect(b.projects.get(P)?.name).toBe("Job");
    expect(merge(b, file)).toEqual(NOTHING);
  });

  test("of two imported projects with one name, the later one in the file is renamed", () => {
    const b = boardOf([]);
    const r = merge(
      b,
      docOf([], [makeProject({ id: P, name: "Work" }), makeProject({ id: Q, name: "work" })]),
    );
    expect(b.projects.get(P)?.name).toBe("Work");
    expect(b.projects.get(Q)?.name).toBe("work (2)");
    expect(r.undo[1]?.after).toMatchObject({ id: Q, name: "work (2)" });
  });

  test("importing the same clashing file again changes nothing", () => {
    const b = boardOf([], [makeProject({ id: P, name: "Work" })]);
    const file = docOf([], [makeProject({ id: Q, name: "Work" })]);
    merge(b, file);
    expect(merge(b, file)).toEqual(NOTHING);
    expect(b.projects.get(Q)?.name).toBe("Work (2)");
  });

  test("merging the board's own document changes nothing, and neither does its undo", () => {
    const b = boardOf(
      [
        makeTask({ id: X, projectId: P, title: "Live" }),
        makeTask({
          id: Y,
          status: "done",
          completedAt: iso(T0 + HOUR),
          updatedAt: iso(T0 + 2 * HOUR),
          deletedAt: iso(T0 + 2 * HOUR),
        }),
      ],
      [
        makeProject({ id: P, name: "Work" }),
        makeProject({ id: R, name: "Old", deletedAt: iso(T0) }),
      ],
    );
    const before = structuredClone(toDoc(b));
    const r = merge(b, structuredClone(toDoc(b)));
    expect(r).toEqual(NOTHING);
    expect(toDoc(b)).toEqual(before);
    undoMerge(b, r.undo);
    expect(toDoc(b)).toEqual(before);
  });

  test("a board holding two live projects with one name merges its own document unchanged", () => {
    // Uniqueness is an input rule, so a stored board can hold a clash. A rename
    // decided before the merge would make " (2)" (from uniqueName) compete with " !ab".
    const name = "x".repeat(56) + " !ab";
    const b = boardOf(
      [],
      [makeProject({ id: P, name }), makeProject({ id: Q, name: name.toUpperCase() })],
    );
    const before = structuredClone(toDoc(b));
    expect(merge(b, structuredClone(toDoc(b)))).toEqual(NOTHING);
    expect(toDoc(b)).toEqual(before);
  });

  test("a task whose project is deleted locally is added and shows under Inbox", () => {
    const b = boardOf([], [makeProject({ id: P, name: "Work", deletedAt: iso(T0) })]);
    const t = makeTask({ id: X, projectId: P });
    expect(merge(b, docOf([t])).added).toBe(1);
    const merged = b.tasks.get(X)!;
    expect(merged.projectId).toBe(P);
    expect(effectiveProjectId(b, merged)).toBe(INBOX_ID);
  });
});

describe("undoMerge", () => {
  test("removes added records and restores the pre-import copy of updated ones", () => {
    const local = makeTask({ id: X, title: "Old" });
    const b = boardOf([local]);
    const before = structuredClone(toDoc(b));
    const r = merge(
      b,
      docOf(
        [makeTask({ id: X, title: "New", updatedAt: iso(T0 + HOUR) }), makeTask({ id: Y })],
        [makeProject({ id: P, name: "Work" })],
      ),
    );
    expect(r).toMatchObject({ added: 2, updated: 1 });
    undoMerge(b, r.undo);
    expect(toDoc(b)).toEqual(before);
  });

  test("keeps a record edited after the merge", () => {
    const b = boardOf([makeTask({ id: X, title: "Old" })]);
    const r = merge(
      b,
      docOf([makeTask({ id: X, title: "New", updatedAt: iso(T0 + HOUR) }), makeTask({ id: Y })]),
    );
    // Edited in place on the same board: undo must not hold the live object.
    editTask(b, X, { title: "Edited" }, T0 + 2 * HOUR);
    editTask(b, Y, { title: "Also edited" }, T0 + 2 * HOUR);
    undoMerge(b, r.undo);
    expect(b.tasks.get(X)?.title).toBe("Edited");
    expect(b.tasks.get(Y)?.title).toBe("Also edited");
  });

  test("puts back a copy, so an edit after the undo leaves the undo record intact", () => {
    const local = makeTask({ id: X, title: "Old" });
    const snapshot = { ...local };
    const b = boardOf([local]);
    const r = merge(b, docOf([makeTask({ id: X, title: "New", updatedAt: iso(T0 + HOUR) })]));
    undoMerge(b, r.undo);
    editTask(b, X, { title: "Edited" }, T0 + 2 * HOUR);
    expect(b.tasks.get(X)?.title).toBe("Edited");
    expect(r.undo[0]?.before).toEqual(snapshot);
  });
});
