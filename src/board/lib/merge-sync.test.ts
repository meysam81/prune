import { afterEach, describe, expect, test, vi } from "vitest";
import { canonicalDoc, mergeImport, mergeSync, mergeSyncInto, undoImport } from "./merge-sync";
import {
  INBOX_ID,
  iso,
  newBoard,
  toDoc,
  type BoardDoc,
  type Project,
  type PurgeEntry,
  type Task,
  SCHEMA_VERSION,
} from "./model";
import { deleteTask, editTask, moveTask, purgeDeleted } from "./ops";
import { boardDocSchema } from "./schema";
import { DAY, HOUR, T0, boardOf, makeProject, makeTask } from "./test-fixtures";
import { columnTasks } from "./view";

const P = "11111111-1111-4111-8111-111111111111";
const Q = "22222222-2222-4222-8222-222222222222";
const X = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const Y = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const Z = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const W = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/** A document with the fixtures' Inbox (created and updated at T0). */
function docOf(tasks: Task[], projects: Project[] = [], purged: PurgeEntry[] = []): BoardDoc {
  return { ...toDoc(boardOf(tasks, projects)), purged };
}

const taskIn = (d: BoardDoc, id: string) => d.tasks.find((t) => t.id === id);
const projectIn = (d: BoardDoc, id: string) => d.projects.find((p) => p.id === id);

/** `mergeSync` in both orders: the canonical results must match. */
function both(a: BoardDoc, b: BoardDoc): BoardDoc {
  const ab = mergeSync(a, b);
  expect(canonicalDoc(mergeSync(b, a))).toBe(canonicalDoc(ab));
  return ab;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("canonicalDoc", () => {
  test("is equal for equal content, whatever the record order or key order", () => {
    const p = makeProject({ id: P, name: "Work" });
    const reordered: Project = {
      updatedAt: p.updatedAt,
      name: p.name,
      id: p.id,
      deletedAt: p.deletedAt,
      createdAt: p.createdAt,
    };
    const tasks = [makeTask({ id: X }), makeTask({ id: Y })];
    const purged = [
      { id: Z, at: iso(T0) },
      { id: W, at: iso(T0) },
    ];
    const a = docOf(tasks, [p], purged);
    const b = docOf([...tasks].reverse(), [reordered], [...purged].reverse());
    expect(canonicalDoc(b)).toBe(canonicalDoc(a));
    const sorted = <T extends { id: string }>(rows: T[]) =>
      [...rows].sort((r, s) => (r.id < s.id ? -1 : 1));
    expect(JSON.parse(canonicalDoc(b))).toEqual({
      schemaVersion: SCHEMA_VERSION,
      projects: sorted(a.projects),
      tasks: sorted(a.tasks),
      purged: sorted(purged),
    });
  });

  test("differs when any value differs, a purge entry's included", () => {
    const a = docOf([], [], [{ id: X, at: iso(T0) }]);
    expect(canonicalDoc(docOf([], [], [{ id: X, at: iso(T0 + 1) }]))).not.toBe(canonicalDoc(a));
  });
});

describe("mergeSync and due", () => {
  test("two devices set different dates: the later updatedAt wins whole, other fields included", () => {
    const a = makeTask({ id: X, title: "a", due: "2026-12-15", updatedAt: iso(T0 + HOUR) });
    const b = makeTask({ id: X, title: "b", due: "2026-12-20", updatedAt: iso(T0 + 2 * HOUR) });
    expect(taskIn(both(docOf([a]), docOf([b])), X)).toEqual(b);
  });

  test("at equal updatedAt the greater canonical JSON wins, in both orders", () => {
    const a = makeTask({ id: X, due: "2026-12-15", updatedAt: iso(T0 + HOUR) });
    const b = makeTask({ id: X, due: "2026-12-20", updatedAt: iso(T0 + HOUR) });
    const r = both(docOf([a]), docOf([b]));
    expect(taskIn(r, X)?.due).toBe("2026-12-20");
  });

  test("a record without due beats its twin with due: null: no unmigrated document may reach the join", () => {
    const { due: _due, ...bare } = makeTask({ id: X });
    const withNull = makeTask({ id: X });
    const merged = mergeSync(docOf([bare as Task]), docOf([withNull]));
    expect(Object.hasOwn(taskIn(merged, X)!, "due")).toBe(false);
  });
});

describe("mergeSync", () => {
  test("Inbox from two devices converges", () => {
    const inbox = (at: number) =>
      makeProject({ id: INBOX_ID, name: "Inbox", createdAt: iso(at), updatedAt: iso(at) });
    const a = docOf([], [inbox(T0)]);
    const b = docOf([], [inbox(T0 + HOUR)]);
    const r = both(a, b);
    // Last write wins on the Inbox too: the later one, whichever side holds it.
    expect(r.projects).toEqual(b.projects);
  });

  test("a purge against a later edit: the record survives and its entry is dropped", () => {
    const edited = makeTask({ id: X, title: "edited", updatedAt: iso(T0 + 2 * HOUR) });
    const r = both(docOf([], [], [{ id: X, at: iso(T0 + HOUR) }]), docOf([edited]));
    expect(taskIn(r, X)).toEqual(edited);
    expect(r.purged).toEqual([]);
  });

  test.each([
    { edit: "equal", updatedAt: T0 + HOUR },
    { edit: "earlier", updatedAt: T0 },
  ])("a purge against an $edit edit: the record is dropped", ({ updatedAt }) => {
    const entry = { id: X, at: iso(T0 + HOUR) };
    const r = both(docOf([], [], [entry]), docOf([makeTask({ id: X, updatedAt: iso(updatedAt) })]));
    expect(taskIn(r, X)).toBeUndefined();
    expect(r.purged).toEqual([entry]);
  });

  test("a purged project goes too, and an edit to it after the purge brings it back", () => {
    const work = makeProject({ id: P, name: "Work", updatedAt: iso(T0 + HOUR) });
    const entry = { id: P, at: iso(T0 + HOUR) };
    expect(projectIn(both(docOf([], [], [entry]), docOf([], [work])), P)).toBeUndefined();
    const renamed = { ...work, name: "Job", updatedAt: iso(T0 + 2 * HOUR) };
    const r = both(docOf([], [], [entry]), docOf([], [renamed]));
    expect(projectIn(r, P)).toEqual(renamed);
    expect(r.purged).toEqual([]);
  });

  test("a purge entry for an id neither side holds is kept (later `at` wins)", () => {
    const r = both(
      docOf([], [], [{ id: X, at: iso(T0) }]),
      docOf([], [], [{ id: X, at: iso(T0 + HOUR) }]),
    );
    expect(r.purged).toEqual([{ id: X, at: iso(T0 + HOUR) }]);
  });

  test("a purge of a tombstone from a clock ahead still removes its record", () => {
    // Another device, its clock ahead, deleted X "at" T0 + 2h; this device's clock reads T0.
    const late = iso(T0 + 2 * HOUR);
    const deletedX = makeTask({ id: X, updatedAt: late, deletedAt: late });
    const here = boardOf([{ ...deletedX }]);
    purgeDeleted(here);
    const r = both(toDoc(here), docOf([deletedX]));
    expect(taskIn(r, X)).toBeUndefined();
    expect(r.purged).toEqual([{ id: X, at: iso(T0 + 2 * HOUR) }]);
  });

  test("an edit made after the delete but before the purge survives the sync", () => {
    const base = boardOf([makeTask({ id: X })]);
    const d0 = structuredClone(base);
    const d2 = structuredClone(base);
    deleteTask(d2, X, T0 + 101);
    purgeDeleted(d2);
    moveTask(d0, X, "doing", T0 + 110);
    const r = both(toDoc(d0), toDoc(d2));
    expect(taskIn(r, X)?.status).toBe("doing");
    expect(taskIn(r, X)?.updatedAt).toBe(iso(T0 + 110));
    expect(r.purged).toEqual([]);
  });

  test("a purge and its own tombstone: the record is dropped and the entry kept", () => {
    const at = iso(T0 + HOUR);
    const tomb = makeTask({ id: X, updatedAt: at, deletedAt: at });
    const r = both(docOf([tomb]), docOf([], [], [{ id: X, at }]));
    expect(taskIn(r, X)).toBeUndefined();
    expect(r.purged).toEqual([{ id: X, at }]);
  });

  test("leaves its inputs untouched and shares no record with them", () => {
    const a = docOf([makeTask({ id: X, projectId: P })], [makeProject({ id: P, name: "Work" })]);
    const b = docOf(
      [makeTask({ id: Y, projectId: Q })],
      [makeProject({ id: Q, name: "work", createdAt: iso(T0 + 1), updatedAt: iso(T0 + 1) })],
    );
    const before = structuredClone([a, b]);
    const r = mergeSync(a, b);
    expect([a, b]).toEqual(before);
    for (const t of r.tasks) t.title = "changed";
    for (const p of r.projects) p.name = "changed";
    expect([a, b]).toEqual(before);
  });
});

const ts = (n: number) => `2026-01-01T00:00:00.00${n}Z`;
const R1 = "00000000-0000-4000-8000-000000000001";
const R2 = "00000000-0000-4000-8000-000000000002";
const R3 = "00000000-0000-4000-8000-000000000003";
const R7 = "00000000-0000-4000-8000-000000000007";
const inboxAt = (c: number, u: number): Project => ({
  id: INBOX_ID,
  name: "Inbox",
  createdAt: ts(c),
  updatedAt: ts(u),
  deletedAt: null,
});
const taskR = (o: Partial<Task> = {}): Task => ({
  id: R7,
  projectId: INBOX_ID,
  title: "a",
  body: "",
  priority: null,
  status: "todo",
  createdAt: ts(1),
  updatedAt: ts(1),
  startedAt: null,
  completedAt: null,
  deletedAt: null,
  due: null,
  ...o,
});
const docR = (projects: Project[], tasks: Task[] = [], purged: PurgeEntry[] = []): BoardDoc => ({
  schemaVersion: SCHEMA_VERSION,
  projects,
  tasks,
  purged,
});
/** The canonical text of the left fold of every permutation of `docs`. */
function allOrders(docs: BoardDoc[]): string[] {
  const perms = (xs: BoardDoc[]): BoardDoc[][] =>
    xs.length <= 1
      ? [xs]
      : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
  return perms(docs).map((p) => canonicalDoc(p.reduce((acc, d) => mergeSync(acc, d))));
}

const m1Docs = (): [BoardDoc, BoardDoc, BoardDoc] => [
  docR(
    [inboxAt(2, 2), { id: R3, name: "Cafe", createdAt: ts(0), updatedAt: ts(1), deletedAt: null }],
    [taskR({ projectId: R3 })],
  ),
  docR([
    inboxAt(2, 5),
    { id: R3, name: "work", createdAt: ts(3), updatedAt: ts(3), deletedAt: ts(3) },
  ]),
  docR([inboxAt(1, 2)], [taskR({ projectId: R1, updatedAt: ts(2), deletedAt: ts(2) })]),
];

describe("mergeSync regressions (review findings)", () => {
  test("a task deleted on one device stays deleted whatever the merge order, three devices", () => {
    const [a, b, c] = m1Docs();
    const texts = allOrders([a, b, c]);
    texts.push(canonicalDoc(mergeSync(a, mergeSync(b, c))));
    expect(new Set(texts).size).toBe(1);
    const r = mergeSync(mergeSync(a, b), c);
    expect(r.tasks).toEqual([taskR({ projectId: R1, updatedAt: ts(2), deletedAt: ts(2) })]);
    for (const rec of [...r.projects, ...r.tasks]) expect(rec.updatedAt).not.toBe(ts(4));
  });

  test("a live project is not lost to a fold, whatever the merge order", () => {
    const a = docR([
      inboxAt(2, 2),
      { id: R2, name: "Work", createdAt: ts(1), updatedAt: ts(1), deletedAt: null },
    ]);
    const b = docR([inboxAt(3, 3)], [], [{ id: R2, at: ts(2) }]);
    const c = docR([
      inboxAt(5, 5),
      { id: R3, name: "work", createdAt: ts(1), updatedAt: ts(1), deletedAt: null },
    ]);
    expect(new Set(allOrders([a, b, c])).size).toBe(1);
    const r = mergeSync(mergeSync(a, b), c);
    expect(r.projects.filter((p) => p.id !== INBOX_ID && p.deletedAt === null)).toEqual([
      { id: R3, name: "work", createdAt: ts(1), updatedAt: ts(1), deletedAt: null },
    ]);
    expect(r.purged).toEqual([{ id: R2, at: ts(2) }]);
  });

  test("grouping does not matter: (a,b),c equals a,(b,c) on the three-device documents", () => {
    const [a, b, c] = m1Docs();
    expect(canonicalDoc(mergeSync(mergeSync(a, b), c))).toBe(
      canonicalDoc(mergeSync(a, mergeSync(b, c))),
    );
  });

  test("two live projects with the same name are both kept, with their tasks as stored", () => {
    const w1 = makeProject({ id: P, name: "Work" });
    const w2 = makeProject({ id: Q, name: "work", createdAt: iso(T0 + 1), updatedAt: iso(T0 + 1) });
    const x = makeTask({ id: X, projectId: P });
    const y = makeTask({ id: Y, projectId: Q, updatedAt: iso(T0 + 5) });
    const r = both(docOf([x], [w1]), docOf([y], [w2]));
    expect(projectIn(r, P)).toEqual(w1);
    expect(projectIn(r, Q)).toEqual(w2);
    expect(taskIn(r, X)).toEqual(x);
    expect(taskIn(r, Y)).toEqual(y);
  });

  test("a task whose project is deleted, purged or absent is kept as stored", () => {
    const gone = makeProject({
      id: P,
      name: "Work",
      deletedAt: iso(T0 + HOUR),
      updatedAt: iso(T0 + HOUR),
    });
    const tasks = [
      makeTask({ id: X, projectId: P }),
      makeTask({ id: Y, projectId: Q }),
      makeTask({ id: Z, projectId: W }),
    ];
    const r = both(docOf(tasks, [gone]), docOf([], [], [{ id: W, at: iso(T0 + 2 * HOUR) }]));
    expect(r.tasks).toEqual([...tasks].sort((s, t) => (s.id < t.id ? -1 : 1)));
  });

  test("the merge creates no Inbox and revives none", () => {
    const noInbox = (): BoardDoc => docR([], [taskR()]);
    expect(mergeSync(noInbox(), noInbox()).projects).toEqual([]);
    const dead: Project = { ...inboxAt(1, 2), deletedAt: ts(2) };
    expect(projectIn(both(docR([dead]), docR([dead])), INBOX_ID)).toEqual(dead);
  });
});

describe("Inbox from different devices", () => {
  test("a fresh device merged with the server's document equals the server's document, so it does not push", () => {
    const server = docOf([makeTask({ id: X })]);
    const local = toDoc(newBoard());
    expect(canonicalDoc(mergeSync(local, server))).toBe(canonicalDoc(server));
    expect(canonicalDoc(mergeSync(server, local))).toBe(canonicalDoc(server));
  });

  test("two Inboxes with different createdAt merge by last write wins, in both orders", () => {
    const inbox = (c: number, u: number): Project =>
      makeProject({ id: INBOX_ID, name: "Inbox", createdAt: iso(c), updatedAt: iso(u) });
    const epoch = docOf([], [inbox(0, 0)]);
    const early = docOf([], [inbox(T0, T0)]);
    const late = docOf([], [inbox(T0 - HOUR, T0 + HOUR)]);
    expect(both(epoch, early).projects).toEqual(early.projects);
    expect(both(early, late).projects).toEqual(late.projects);
    // Equal updatedAt, different createdAt: the greater canonical JSON wins, whichever side holds it.
    const a = docOf([], [inbox(T0 - 5, T0)]);
    const b = docOf([], [inbox(T0 - 2, T0)]);
    const winner = canonicalDoc(mergeSync(a, b));
    expect(canonicalDoc(mergeSync(b, a))).toBe(winner);
    expect([canonicalDoc(a), canonicalDoc(b)]).toContain(winner);
  });
});

describe("mergeSyncInto", () => {
  test("returns false and leaves the draft as it was when the remote adds nothing", () => {
    const b = boardOf([makeTask({ id: Y }), makeTask({ id: X })], [makeProject({ id: P })]);
    const before = toDoc(b);
    const remote = structuredClone(before);
    remote.tasks.reverse();
    expect(mergeSyncInto(b, remote)).toBe(false);
    expect(toDoc(b)).toEqual(before);
  });

  test("applies the merge in place: ids it holds keep their order, new ids go last", () => {
    const deleted = makeTask({ id: W, deletedAt: iso(T0) });
    const b = boardOf([makeTask({ id: Y }), makeTask({ id: X }), deleted]);
    const edited = makeTask({ id: X, title: "edited", updatedAt: iso(T0 + HOUR) });
    const z = makeTask({ id: Z });
    const remote = docOf([edited, z], [], [{ id: W, at: iso(T0 + 1) }]);
    expect(mergeSyncInto(b, remote)).toBe(true);
    expect([...b.tasks.keys()]).toEqual([Y, X, Z]);
    expect(b.tasks.get(X)).toEqual(edited);
    expect([...b.purged]).toEqual([[W, iso(T0 + 1)]]);
  });
});

describe("mergeImport", () => {
  test("mergeImport brings a purged record back with a later updatedAt and drops the entry", () => {
    const fromFile = makeTask({ id: X, title: "from file" });
    const kept = makeTask({ id: Y, title: "never purged" });
    const b = boardOf([]);
    b.purged.set(X, iso(T0 + HOUR));
    b.purged.set(Z, iso(T0 + HOUR));
    const file = docOf([fromFile, kept]);
    const r = mergeImport(b, file, T0 + 2 * HOUR);
    expect(r).toMatchObject({ added: 2, updated: 0 });
    expect(b.tasks.get(X)).toEqual({ ...fromFile, updatedAt: iso(T0 + 2 * HOUR) });
    expect(b.tasks.get(Y)).toEqual(kept);
    expect([...b.purged.keys()]).toEqual([Z]);
    expect(taskIn(file, X)).toEqual(fromFile);
    // It now beats the purge on a device that still holds the entry.
    const synced = both(toDoc(b), docOf([], [], [{ id: X, at: iso(T0 + HOUR) }]));
    expect(taskIn(synced, X)).toEqual(b.tasks.get(X));
  });

  test("an imported record at the last valid instant, purged here, still gives a schema-valid document", () => {
    const last = "9999-12-31T23:59:59.999Z";
    const b = boardOf([]);
    b.purged.set(X, iso(T0 + HOUR));
    mergeImport(b, docOf([makeTask({ id: X, updatedAt: last })]), T0 + 2 * HOUR);
    expect(boardDocSchema.safeParse(toDoc(b)).success).toBe(true);
  });

  test("on a clock behind the purge, the record still comes back later than the entry", () => {
    const b = boardOf([]);
    b.purged.set(X, iso(T0 + HOUR));
    mergeImport(b, docOf([makeTask({ id: X })]), T0 - DAY);
    expect(b.tasks.get(X)?.updatedAt).toBe(iso(T0 + HOUR + 1));
    expect(b.purged.size).toBe(0);
  });

  test("a purged project comes back too", () => {
    const b = boardOf([]);
    b.purged.set(P, iso(T0 + HOUR));
    mergeImport(b, docOf([], [makeProject({ id: P, name: "Work" })]), T0 + 2 * HOUR);
    expect(b.projects.get(P)?.updatedAt).toBe(iso(T0 + 2 * HOUR));
    expect(b.purged.size).toBe(0);
  });
});

describe("undoImport", () => {
  test("the reviewer's counterexample: Undo on the laptop leaves the phone's records live everywhere", () => {
    // The phone exports its board; the laptop imports the file, then presses Undo.
    const groceries = makeProject({ id: P, name: "Groceries" });
    const card = makeTask({ id: X, projectId: P, title: "phone card" });
    const inboxCard = makeTask({ id: Y, title: "inbox card" });
    const phone = docOf([card, inboxCard], [groceries]);
    const laptop = boardOf([]);
    undoImport(laptop, mergeImport(laptop, structuredClone(phone), T0 + HOUR));
    const undone = toDoc(laptop);

    // Later the two meet through sync, in either order.
    for (const combined of [mergeSync(phone, undone), mergeSync(undone, phone)]) {
      expect(combined.purged).toEqual([]);
      expect(projectIn(combined, P)).toEqual(groceries);
      expect(taskIn(combined, X)).toEqual(card);
      expect(taskIn(combined, Y)).toEqual(inboxCard);
    }
    expect(undone.purged).toEqual([]);
    expect([...undone.projects, ...undone.tasks].some((r) => r.deletedAt !== null)).toBe(false);
  });

  test("after Undo the document equals the one before the import: added ids absent, overwritten ones as they were", () => {
    const old = makeTask({ id: X, title: "old" });
    const work = makeProject({ id: P, name: "Work" });
    const untouched = makeTask({ id: Z, title: "untouched" });
    const a = boardOf([{ ...old }, { ...untouched }], [{ ...work }]);
    a.purged.set(W, iso(T0));
    const before = structuredClone(toDoc(a));
    const file = docOf(
      [
        makeTask({ id: X, title: "new", updatedAt: iso(T0 + HOUR) }),
        makeTask({ id: Y, projectId: Q, title: "added", updatedAt: iso(T0 + HOUR) }),
      ],
      [
        makeProject({ id: P, name: "Job", updatedAt: iso(T0 + HOUR) }),
        makeProject({ id: Q, name: "Home" }),
      ],
    );
    const r = mergeImport(a, file, T0 + 2 * HOUR);
    expect(r).toMatchObject({ added: 2, updated: 2 });
    undoImport(a, r);
    expect(toDoc(a)).toEqual(before);
  });

  test("an id the import brought back from a purge goes back to its old purge entry", () => {
    const a = boardOf([]);
    a.purged.set(Y, iso(T0 + HOUR));
    const before = structuredClone(toDoc(a));
    undoImport(a, mergeImport(a, docOf([makeTask({ id: Y })]), T0 + 2 * HOUR));
    expect(toDoc(a)).toEqual(before);
  });

  test("re-importing the same file after Undo adds the records again", () => {
    const a = boardOf([]);
    const file = docOf([makeTask({ id: Y })], [makeProject({ id: P, name: "Work" })]);
    const first = mergeImport(a, file, T0 + HOUR);
    undoImport(a, first);
    const again = mergeImport(a, file, T0 + 2 * HOUR);
    expect(again).toEqual(first);
    expect(toDoc(a)).toEqual(
      toDoc(boardOf([makeTask({ id: Y })], [makeProject({ id: P, name: "Work" })])),
    );
  });

  test("an undoImport after a local edit of the imported task leaves that task alone", () => {
    const a = boardOf([]);
    const r = mergeImport(a, docOf([makeTask({ id: Y, title: "added" })]), T0 + HOUR);
    editTask(a, Y, { title: "kept" }, T0 + 2 * HOUR);
    undoImport(a, r);
    expect(a.tasks.get(Y)).toMatchObject({ title: "kept", deletedAt: null });
    expect(a.purged.size).toBe(0);
  });

  test("a card moved into an imported project, then the import undone, shows under the Inbox", () => {
    const a = boardOf([makeTask({ id: Z, title: "mine" })]);
    const file = docOf([makeTask({ id: Y, projectId: P })], [makeProject({ id: P, name: "Work" })]);
    const r = mergeImport(a, file, T0 + HOUR);
    editTask(a, Z, { projectId: P }, T0 + 2 * HOUR);
    undoImport(a, r);
    // Edited since the import, so Undo leaves it pointing at the removed project;
    // the views resolve that to the Inbox (M1's rule); the merge never edits it.
    expect(a.projects.has(P)).toBe(false);
    expect(a.tasks.get(Z)?.projectId).toBe(P);
    expect(columnTasks(a, "all", "todo").map((t) => t.id)).toEqual([Z]);
    expect(columnTasks(a, INBOX_ID, "todo").map((t) => t.id)).toEqual([Z]);
    expect(taskIn(mergeSync(toDoc(a), toDoc(a)), Z)?.projectId).toBe(P);
  });

  test("a purged id the import brought back and the user edited since stays, with no purge entry", () => {
    const a = boardOf([]);
    a.purged.set(Y, iso(T0 + HOUR));
    const r = mergeImport(a, docOf([makeTask({ id: Y, title: "added" })]), T0 + 2 * HOUR);
    editTask(a, Y, { title: "kept" }, T0 + 3 * HOUR);
    undoImport(a, r);
    expect(a.tasks.get(Y)?.title).toBe("kept");
    expect(a.purged.size).toBe(0);
  });
});
