import { afterEach, describe, expect, test, vi } from "vitest";
import { canonical } from "./merge";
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
} from "./model";
import { editTask, purgeDeleted } from "./ops";
import { boardDocSchema } from "./schema";
import { DAY, HOUR, T0, boardOf, makeProject, makeTask } from "./test-fixtures";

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
      schemaVersion: 2,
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

describe("mergeSync", () => {
  test("Inbox from two devices converges", () => {
    const a = toDoc(newBoard(T0));
    const b = toDoc(newBoard(T0 + HOUR));
    const r = both(a, b);
    // Last write wins on the Inbox too: the later one, whichever side holds it.
    expect(r.projects).toEqual(b.projects);
  });

  test("two Work projects fold into the older, its tasks move, the other is deleted", () => {
    const work = makeProject({ id: P, name: "Work", updatedAt: iso(T0 + HOUR) });
    const late = iso(T0 + 2 * HOUR);
    const work2 = makeProject({ id: Q, name: "work", createdAt: late, updatedAt: late });
    const x = makeTask({ id: X, projectId: P });
    const y = makeTask({ id: Y, projectId: Q, createdAt: late, updatedAt: iso(T0 + 3 * HOUR) });
    const gone = makeTask({
      id: Z,
      projectId: Q,
      createdAt: late,
      updatedAt: late,
      deletedAt: late,
    });
    const r = both(docOf([x], [work]), docOf([y, gone], [work2]));
    const folded = iso(T0 + 2 * HOUR + 1);
    expect(projectIn(r, P)).toEqual(work);
    expect(projectIn(r, Q)).toEqual({ ...work2, updatedAt: folded, deletedAt: folded });
    expect(taskIn(r, X)).toEqual(x);
    expect(taskIn(r, Y)).toEqual({ ...y, projectId: P, updatedAt: iso(T0 + 3 * HOUR + 1) });
    // A deleted task keeps its project, as M1's deleteProject leaves it.
    expect(taskIn(r, Z)).toEqual(gone);
  });

  test("of two projects created at once, the smaller id is kept", () => {
    const r = both(
      docOf([], [makeProject({ id: Q, name: "Work" })]),
      docOf([], [makeProject({ id: P, name: "Work" })]),
    );
    expect(projectIn(r, P)?.deletedAt).toBeNull();
    expect(projectIn(r, Q)?.deletedAt).not.toBeNull();
  });

  test("the Inbox is never folded", () => {
    const named = makeProject({ id: P, name: "inbox", createdAt: iso(T0 - DAY) });
    const r = both(toDoc(newBoard(T0)), docOf([], [named]));
    expect(projectIn(r, INBOX_ID)?.deletedAt).toBeNull();
    expect(projectIn(r, P)).toEqual(named);
  });

  test("a card added offline to the folded-away project lands in the keeper", () => {
    const work = makeProject({ id: P, name: "Work" });
    const late = iso(T0 + HOUR);
    const work2 = makeProject({ id: Q, name: "Work", createdAt: late, updatedAt: late });
    const folded = mergeSync(docOf([], [work]), docOf([], [work2]));
    const z = makeTask({ id: Z, projectId: Q, createdAt: late, updatedAt: iso(T0 + 4 * HOUR) });
    const r = both(folded, docOf([z], [work2]));
    expect(projectIn(r, Q)?.deletedAt).toBe(iso(T0 + HOUR + 1));
    expect(taskIn(r, Z)).toEqual({ ...z, projectId: P, updatedAt: iso(T0 + 4 * HOUR + 1) });
  });

  test("a card added offline to a deleted project lands in the Inbox", () => {
    const live = makeProject({ id: P, name: "Work" });
    const deleted = { ...live, updatedAt: iso(T0 + 2 * HOUR), deletedAt: iso(T0 + 2 * HOUR) };
    const z = makeTask({ id: Z, projectId: P, updatedAt: iso(T0 + HOUR) });
    const r = both(docOf([], [deleted]), docOf([z], [live]));
    expect(projectIn(r, P)).toEqual(deleted);
    // Moved later than both the card and its project.
    expect(taskIn(r, Z)).toEqual({ ...z, projectId: INBOX_ID, updatedAt: iso(T0 + 2 * HOUR + 1) });
  });

  test("a card whose deleted project shares a live project's name lands there", () => {
    const old = makeProject({ id: P, name: "Work" });
    const deleted = { ...old, updatedAt: iso(T0 + HOUR), deletedAt: iso(T0 + HOUR) };
    const late = iso(T0 + 2 * HOUR);
    const work = makeProject({ id: Q, name: "work", createdAt: late, updatedAt: late });
    const z = makeTask({ id: Z, projectId: P, updatedAt: iso(T0 + 3 * HOUR) });
    const r = both(docOf([], [deleted, work]), docOf([z], [old]));
    expect(projectIn(r, P)).toEqual(deleted);
    expect(projectIn(r, Q)).toEqual(work);
    expect(taskIn(r, Z)).toEqual({ ...z, projectId: Q, updatedAt: iso(T0 + 3 * HOUR + 1) });
  });

  test("a card whose project is gone everywhere lands in the Inbox", () => {
    const z = makeTask({ id: Z, projectId: P, updatedAt: iso(T0 + HOUR) });
    const r = both(docOf([], [], [{ id: P, at: iso(T0 + 2 * HOUR) }]), docOf([z]));
    expect(taskIn(r, Z)).toEqual({ ...z, projectId: INBOX_ID, updatedAt: iso(T0 + HOUR + 1) });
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

  test("a clock-behind purge (Task 1 rule) still removes its record", () => {
    // Another device, its clock ahead, deleted X "at" T0 + 2h; this device's clock reads T0.
    const late = iso(T0 + 2 * HOUR);
    const deletedX = makeTask({ id: X, updatedAt: late, deletedAt: late });
    const here = boardOf([{ ...deletedX }]);
    purgeDeleted(here, T0);
    const r = both(toDoc(here), docOf([deletedX]));
    expect(taskIn(r, X)).toBeUndefined();
    expect(r.purged).toEqual([{ id: X, at: iso(T0 + 2 * HOUR + 1) }]);
  });

  test("a missing Inbox comes back at the earliest timestamp of either document, a deleted one undeleted", () => {
    const noInbox = (d: BoardDoc): BoardDoc => ({
      ...d,
      projects: d.projects.filter((p) => p.id !== INBOX_ID),
    });
    const x = makeTask({ id: X, createdAt: iso(T0 + HOUR), updatedAt: iso(T0 + HOUR) });
    const r = both(noInbox(docOf([x])), noInbox(docOf([], [], [{ id: Y, at: iso(T0 - HOUR) }])));
    const earliest = iso(T0 - HOUR);
    expect(projectIn(r, INBOX_ID)).toEqual({
      id: INBOX_ID,
      name: "Inbox",
      createdAt: earliest,
      updatedAt: earliest,
      deletedAt: null,
    });
    const empty = noInbox(docOf([]));
    expect(projectIn(mergeSync(empty, empty), INBOX_ID)?.createdAt).toBe(iso(0));

    const deleted = makeProject({ id: INBOX_ID, name: "Inbox", deletedAt: iso(T0) });
    const undeleted = projectIn(both(docOf([], [deleted]), docOf([], [deleted])), INBOX_ID);
    expect(undeleted).toEqual({ ...deleted, deletedAt: null, updatedAt: iso(T0 + 1) });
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
  test.each([
    {
      clock: "ahead of the file",
      importAt: T0 + 2 * HOUR,
      undoAt: T0 + 3 * HOUR,
      later: T0 + 3 * HOUR,
    },
    // The file came from a device whose clock was ahead: Undo still writes later than it.
    {
      clock: "behind the file's timestamps",
      importAt: T0 - HOUR,
      undoAt: T0 - HOUR,
      later: T0 + HOUR + 1,
    },
  ])("Undo outlives the push, on a clock $clock", ({ importAt, undoAt, later }) => {
    const old = makeTask({ id: X, title: "old" });
    const added = makeTask({ id: Y, title: "added", updatedAt: iso(T0 + HOUR) });
    const file = docOf([makeTask({ id: X, title: "new", updatedAt: iso(T0 + HOUR) }), added]);
    const a = boardOf([{ ...old }]);
    const r = mergeImport(a, file, importAt);
    expect(r).toMatchObject({ added: 1, updated: 1 });
    // A pushes the import, and device B pulls it.
    const pushed = structuredClone(toDoc(a));
    const b = mergeSync(docOf([{ ...old }]), pushed);
    expect(taskIn(b, Y)?.deletedAt).toBeNull();

    undoImport(a, r, undoAt);
    const undone = toDoc(a);
    // The added task is deleted (recoverable), never purged; the overwritten one is back.
    const deletedY = { ...added, updatedAt: iso(later), deletedAt: iso(later) };
    expect(taskIn(undone, Y)).toEqual(deletedY);
    expect(undone.purged).toEqual([]);
    expect(taskIn(undone, X)).toEqual({ ...old, updatedAt: iso(later) });

    // A's next pull keeps the undone state, and the server copy merges to it from either side.
    expect(canonicalDoc(mergeSync(undone, pushed))).toBe(canonicalDoc(undone));
    expect(canonicalDoc(mergeSync(pushed, undone))).toBe(canonicalDoc(undone));
    // B converges to it.
    const onB = mergeSync(b, undone);
    expect(canonicalDoc(onB)).toBe(canonicalDoc(undone));
    expect(taskIn(onB, Y)).toEqual(deletedY);
    expect(taskIn(onB, X)?.title).toBe("old");
  });

  test("Undo of an import never removes the source device's records: they come back deleted, never absent", () => {
    // The phone exports its board; the laptop imports the file, then presses Undo.
    const groceries = makeProject({ id: P, name: "Groceries" });
    const card = makeTask({ id: X, projectId: P, title: "phone card" });
    const inboxCard = makeTask({ id: Y, title: "inbox card" });
    const phone = docOf([card, inboxCard], [groceries]);
    const laptop = boardOf([]);
    const undoAt = T0 + HOUR + 5000;
    undoImport(laptop, mergeImport(laptop, structuredClone(phone), T0 + HOUR), undoAt);
    const undone = toDoc(laptop);
    expect(undone.purged).toEqual([]);

    // Later the phone syncs with the laptop's document, in either order.
    const at = iso(undoAt);
    for (const combined of [mergeSync(phone, undone), mergeSync(undone, phone)]) {
      expect(combined.purged).toEqual([]);
      expect(projectIn(combined, P)).toEqual({ ...groceries, updatedAt: at, deletedAt: at });
      expect(taskIn(combined, X)).toEqual({ ...card, updatedAt: at, deletedAt: at });
      expect(taskIn(combined, Y)).toEqual({ ...inboxCard, updatedAt: at, deletedAt: at });
    }
  });

  test("Undo deletes an added project as the app does: a task moved into it since goes to the Inbox", () => {
    const mine = makeTask({ id: Z, title: "mine" });
    const a = boardOf([{ ...mine }]);
    const file = docOf([makeTask({ id: Y, projectId: P })], [makeProject({ id: P, name: "Work" })]);
    const r = mergeImport(a, file, T0 + HOUR);
    editTask(a, Z, { projectId: P }, T0 + 2 * HOUR);
    undoImport(a, r, T0 + 3 * HOUR);
    const at = iso(T0 + 3 * HOUR);
    expect(a.projects.get(P)).toMatchObject({ updatedAt: at, deletedAt: at });
    // The imported task is deleted where it is; this device's own task stays live.
    expect(a.tasks.get(Y)).toMatchObject({ projectId: P, updatedAt: at, deletedAt: at });
    expect(a.tasks.get(Z)).toMatchObject({ projectId: INBOX_ID, deletedAt: null });
    expect(a.purged.size).toBe(0);
  });

  test("an undoImport after a local edit of the imported task leaves that task alone", () => {
    const a = boardOf([]);
    const r = mergeImport(a, docOf([makeTask({ id: Y, title: "added" })]), T0 + HOUR);
    editTask(a, Y, { title: "kept" }, T0 + 2 * HOUR);
    undoImport(a, r, T0 + 3 * HOUR);
    expect(a.tasks.get(Y)).toMatchObject({ title: "kept", deletedAt: null });
    expect(a.purged.size).toBe(0);
  });

  test("import, Undo, then the same file again: the deleted copy is newer, so the record stays deleted", () => {
    const a = boardOf([]);
    const file = docOf([makeTask({ id: Y })]);
    undoImport(a, mergeImport(a, file, T0 + HOUR), T0 + 2 * HOUR);
    const deleted = a.tasks.get(Y);
    expect(deleted?.deletedAt).toBe(iso(T0 + 2 * HOUR));
    expect(mergeImport(a, file, T0 + 3 * HOUR)).toMatchObject({ added: 0, updated: 0 });
    expect(a.tasks.get(Y)).toEqual(deleted);
    expect(a.purged.size).toBe(0);
  });
});

// ---- Seeded properties ----

type Rand = () => number;

function mulberry32(seed: number): Rand {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rand: Rand, n: number) => Math.floor(rand() * n);
const pick = <T>(rand: Rand, xs: readonly T[]): T => xs[int(rand, xs.length)]!;
const pooled = (prefix: string, n: number) =>
  Array.from(
    { length: n },
    (_, i) => `${prefix}-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  );

// Small, disjoint pools: ids, names and timestamps collide often.
const TASK_IDS = pooled("aaaaaaaa", 6);
const PROJECT_IDS = pooled("bbbbbbbb", 4);
const NAMES = ["Work", "work", "Home", "Errands"];
const TITLES = ["a", "b"];

/** Timestamps a few ms apart, so equal `updatedAt` and purge `at` values meet often. */
function span(rand: Rand): { createdAt: string; updatedAt: string } {
  const c = int(rand, 4);
  return { createdAt: iso(T0 + c), updatedAt: iso(T0 + c + int(rand, 4)) };
}

/** A schema-valid document; the Inbox is sometimes missing or deleted. */
function randomDoc(rand: Rand): BoardDoc {
  const projects: Project[] = [];
  const inbox = rand();
  if (inbox < 0.9) {
    const s = span(rand);
    const deletedAt = inbox < 0.8 ? null : s.updatedAt;
    projects.push({ id: INBOX_ID, name: "Inbox", ...s, deletedAt });
  }
  for (const id of PROJECT_IDS) {
    if (rand() < 0.4) continue;
    const s = span(rand);
    projects.push({
      id,
      name: pick(rand, NAMES),
      ...s,
      deletedAt: rand() < 0.3 ? s.updatedAt : null,
    });
  }
  const tasks: Task[] = [];
  for (const id of TASK_IDS) {
    if (rand() < 0.4) continue;
    const s = span(rand);
    tasks.push({
      id,
      projectId: pick(rand, [INBOX_ID, ...PROJECT_IDS]),
      title: pick(rand, TITLES),
      body: "",
      priority: null,
      status: "todo",
      ...s,
      startedAt: null,
      completedAt: null,
      deletedAt: rand() < 0.25 ? s.updatedAt : null,
    });
  }
  const purged: PurgeEntry[] = [];
  for (const id of [...TASK_IDS, ...PROJECT_IDS]) {
    if (rand() < 0.15) purged.push({ id, at: iso(T0 + int(rand, 8)) });
  }
  return { schemaVersion: 2, projects, tasks, purged };
}

/** Two random documents; some of `a`'s records reach `b` unchanged. */
function randomPair(rand: Rand): [BoardDoc, BoardDoc] {
  const a = randomDoc(rand);
  const b = randomDoc(rand);
  const share = <T extends { id: string }>(from: T[], to: T[]) => {
    for (const r of from) {
      if (rand() >= 0.3) continue;
      const i = to.findIndex((x) => x.id === r.id);
      if (i === -1) to.push({ ...r });
      else to[i] = { ...r };
    }
  };
  share(a.projects, b.projects);
  share(a.tasks, b.tasks);
  return [a, b];
}

const valid = (d: BoardDoc) => boardDocSchema.safeParse(d).success;
const sortedById = (rows: { id: string }[]) =>
  rows.every((r, i) => i === 0 || rows[i - 1]!.id < r.id);
const copiesOf = (docs: BoardDoc[], id: string) =>
  docs.flatMap((d) => [...d.tasks, ...d.projects]).filter((r) => r.id === id);

describe("mergeSync properties", () => {
  test("200 seeded pairs: commutative, idempotent, absorbs its inputs, no orphans, no purged record", () => {
    let cases = 0;
    let purgeHits = 0;
    let folds = 0;
    let moves = 0;
    let ties = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const [a, b] = randomPair(mulberry32(seed));
      expect(valid(a) && valid(b), `seed ${seed}: generator`).toBe(true);
      const inputs = structuredClone([a, b]);
      const r = mergeSync(a, b);
      const at = `seed ${seed}`;

      expect(canonicalDoc(mergeSync(b, a)), at).toBe(canonicalDoc(r));
      expect(mergeSync(r, r), at).toEqual(r);
      expect(mergeSync(r, a), at).toEqual(r);
      expect(mergeSync(r, b), at).toEqual(r);
      expect([a, b], at).toEqual(inputs);
      expect(valid(r), at).toBe(true);
      expect(sortedById(r.projects) && sortedById(r.tasks) && sortedById(r.purged), at).toBe(true);

      const projects = new Map(r.projects.map((p) => [p.id, p]));
      expect(projects.get(INBOX_ID)?.deletedAt, at).toBeNull();
      for (const t of r.tasks) {
        if (t.deletedAt === null) expect(projects.get(t.projectId)?.deletedAt, at).toBeNull();
      }
      const purged = new Map(r.purged.map((e) => [e.id, e.at]));
      for (const rec of [...r.tasks, ...r.projects]) {
        const entry = purged.get(rec.id);
        if (entry !== undefined) {
          expect(Date.parse(rec.updatedAt), at).toBeGreaterThan(Date.parse(entry));
        }
      }

      // What the pair exercised, so the floors below keep the generator honest.
      const ids = new Set([...a.purged, ...b.purged].map((e) => e.id));
      if ([...ids].some((id) => copiesOf([a, b], id).length > 0)) purgeHits++;
      const written = (rec: Task | Project) =>
        copiesOf([a, b], rec.id).every((c) => canonical(c) !== canonical(rec));
      if (r.projects.some((p) => p.id !== INBOX_ID && written(p))) folds++;
      if (r.tasks.some(written)) moves++;
      const tied = [...a.tasks, ...a.projects].some((x) =>
        copiesOf([b], x.id).some(
          (y) => y.updatedAt === x.updatedAt && canonical(y) !== canonical(x),
        ),
      );
      if (tied) ties++;
      cases++;
    }
    expect(cases).toBe(200);
    const hit = { purgeHits, folds, moves, ties };
    expect(Math.min(purgeHits, folds, moves, ties), JSON.stringify(hit)).toBeGreaterThanOrEqual(40);
  });

  test("no clock: 100 cases merge the same at two system times", () => {
    vi.useFakeTimers();
    const run = () => {
      const out: string[] = [];
      for (let seed = 1; seed <= 100; seed++) {
        const [a, b] = randomPair(mulberry32(seed));
        out.push(canonicalDoc(mergeSync(a, b)));
      }
      return out;
    };
    vi.setSystemTime(0);
    const first = run();
    vi.setSystemTime(T0 + 365 * DAY);
    expect(run()).toEqual(first);
  });

  test("Review Focus 5: three devices converge through one server, and the exchange stops", () => {
    const stuck: number[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const rand = mulberry32(seed);
      const devices = [randomDoc(rand), randomDoc(rand), randomDoc(rand)];
      let server = randomDoc(rand);
      let pushes = 0;
      /** Pull and merge, then push only when the result differs from the server's copy. */
      const sync = (i: number) => {
        const d = mergeSync(devices[i]!, server);
        devices[i] = d;
        if (canonicalDoc(d) !== canonicalDoc(server)) {
          server = d;
          pushes++;
        }
      };
      for (let round = 0; round < 40; round++) sync(int(rand, 3));
      const settled = () => devices.every((d) => canonicalDoc(d) === canonicalDoc(server));
      for (let quiet = 0; quiet < 10 && !settled(); quiet++) for (let i = 0; i < 3; i++) sync(i);
      if (!settled()) {
        stuck.push(seed);
        continue;
      }
      // Settled means quiet: one more round pushes nothing.
      const before = pushes;
      for (let i = 0; i < 3; i++) sync(i);
      if (pushes !== before) stuck.push(seed);
    }
    expect(stuck).toEqual([]);
  });
});
