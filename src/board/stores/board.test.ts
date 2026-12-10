import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type DesktopPermission } from "../lib/desktop";
import { KEYS, damagedKey, type KV } from "../lib/kv";
import { MSG } from "../lib/messages";
import {
  INBOX_ID,
  SCHEMA_VERSION,
  iso,
  toDoc,
  type BoardDoc,
  type Prefs,
  type Project,
  type Task,
} from "../lib/model";
import {
  DAY,
  HOUR,
  T0,
  boardOf,
  makeProject,
  makeTask,
  memoryKV,
  newerDocText,
} from "../lib/test-fixtures";
import { writeMarker } from "../../sync/marker";
import { withTz } from "../lib/test-tz";
import { exportDoc, parseImport } from "../lib/transfer";
import { useBoardStore } from "./board";

type Fail = (op: "get" | "set" | "remove", key: string) => Error | null;
type TestKV = ReturnType<typeof memoryKV>;

const P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const X = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const Y = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

let ids = 0;
/** Valid v4 UUIDs, distinct across every store in a test. */
const uuid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;

const quota = () => new DOMException("The quota has been exceeded.", "QuotaExceededError");
const failSet =
  (key: string, err: () => Error): Fail =>
  (op, k) =>
    op === "set" && k === key ? err() : null;

/** A seeded memoryKV whose failures are switched on later with `failWith`. */
function storage(seed: Record<string, string> = {}) {
  let fail: Fail = () => null;
  const kv = memoryKV((op, key) => fail(op, key));
  for (const [k, v] of Object.entries(seed)) kv.set(k, v);
  return { kv, failWith: (f: Fail) => void (fail = f) };
}

const boardText = (tasks: Task[], projects: Project[] = []) =>
  JSON.stringify(toDoc(boardOf(tasks, projects)));

const prefsText = (p: Partial<Prefs>) => JSON.stringify(p);

/** One tab: its own pinia on a shared KV, the clock fixed at `clock`. */
let clock = T0;
function tab(kv: KV, persist: () => Promise<boolean> = async () => false) {
  setActivePinia(createPinia());
  const store = useBoardStore();
  store.init({ kv, now: () => clock, uuid, persist });
  return store;
}

const stored = (kv: TestKV): BoardDoc => JSON.parse(kv.dump()[KEYS.board] ?? "null");
const storedPrefs = (kv: TestKV): Partial<Prefs> => JSON.parse(kv.dump()[KEYS.prefs] ?? "{}");
const titles = (tasks: Task[]) => tasks.map((t) => t.title).sort();
const boardWrites = (set: { mock: { calls: unknown[][] } }) =>
  set.mock.calls.filter(([k]) => k === KEYS.board).length;

/** Lets the `persist()` promise chain settle. */
async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  clock = T0;
  vi.useFakeTimers();
  // Far from the injected clock: a stray Date.now() would write 1970 timestamps.
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("two tabs", () => {
  test("a tab that heard no storage event still commits onto the newest board", () => {
    const { kv } = storage();
    const a = tab(kv);
    const b = tab(kv);
    expect(a.addTask("a", null)).toBe(true);
    expect(b.addTask("b", null)).toBe(true);
    expect(titles(stored(kv).tasks)).toEqual(["a", "b"]);
    expect(titles([...b.board.tasks.values()])).toEqual(["a", "b"]);
  });

  test("a prune:board storage event reloads the other tab", () => {
    const { kv } = storage();
    const a = tab(kv);
    const b = tab(kv);
    a.addTask("a", null);
    b.onStorage({ key: KEYS.board });
    expect(titles(b.columns.todo)).toEqual(["a"]);
  });

  test("probe and prefs events are ignored; a null key (storage cleared) reloads", () => {
    const { kv } = storage();
    const a = tab(kv);
    const b = tab(kv);
    a.addTask("a", null);
    b.onStorage({ key: KEYS.probe });
    b.onStorage({ key: KEYS.prefs });
    expect(b.columns.todo).toEqual([]);
    b.onStorage({ key: null });
    expect(titles(b.columns.todo)).toEqual(["a"]);
  });

  test("Review Focus 5: the viewed project deleted in another tab falls back to all, in memory only", () => {
    const { kv } = storage({ [KEYS.board]: boardText([], [makeProject({ id: P, name: "Work" })]) });
    const a = tab(kv);
    const b = tab(kv);
    b.setView(P);
    a.deleteProject(P);
    b.onStorage({ key: KEYS.board });
    expect(b.prefs.view).toBe("all");
    expect(b.viewLabel).toBe("All projects");
    expect(storedPrefs(kv).view).toBe(P);
  });

  test("a commit that finds the viewed project deleted elsewhere falls back to all", () => {
    const { kv } = storage({ [KEYS.board]: boardText([], [makeProject({ id: P, name: "Work" })]) });
    const a = tab(kv);
    const b = tab(kv);
    b.setView(P);
    a.deleteProject(P);
    expect(b.addTask("x", null)).toBe(true);
    expect(b.prefs.view).toBe("all");
    expect(stored(kv).tasks[0]!.projectId).toBe(INBOX_ID);
  });

  test("Inbox stays a valid view across a reload", () => {
    const { kv } = storage();
    tab(kv).setView(INBOX_ID);
    const again = tab(kv);
    expect(again.prefs.view).toBe(INBOX_ID);
    expect(again.viewLabel).toBe("Inbox");
  });

  test("a pref write saves only its key and keeps this tab's view", () => {
    const { kv } = storage({ [KEYS.board]: boardText([], [makeProject({ id: P, name: "Work" })]) });
    const a = tab(kv);
    const b = tab(kv);
    b.setView(P);
    a.setHideDone(true);
    expect(a.prefs.view).toBe("all");
    expect(a.prefs.hideDone).toBe(true);
    expect(storedPrefs(kv)).toMatchObject({ view: P, hideDone: true });
  });
});

describe("undo", () => {
  const seeded = () => storage({ [KEYS.board]: boardText([makeTask({ id: X, title: "x" })]) });

  test("delete then Undo restores the task; a second Undo writes nothing", () => {
    const { kv } = seeded();
    const s = tab(kv);
    s.deleteTask(X);
    expect(stored(kv).tasks[0]!.deletedAt).not.toBeNull();
    const undo = s.toasts[0]!.undo!;
    expect(s.toasts[0]).toMatchObject({ text: MSG.taskDeleted, focus: true });
    const set = vi.spyOn(kv, "set");
    undo();
    expect(stored(kv).tasks[0]!.deletedAt).toBeNull();
    expect(s.toasts).toEqual([]);
    expect(boardWrites(set)).toBe(1);
    undo();
    expect(boardWrites(set)).toBe(1);
  });

  test("Review Focus 4: the toast is gone after 5000 ms, and its Undo then does nothing", () => {
    const { kv } = seeded();
    const s = tab(kv);
    s.deleteTask(X);
    const undo = s.toasts[0]!.undo!;
    vi.advanceTimersByTime(4999);
    expect(s.toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(s.toasts).toEqual([]);
    const set = vi.spyOn(kv, "set");
    undo();
    expect(set).not.toHaveBeenCalled();
    expect(stored(kv).tasks[0]!.deletedAt).not.toBeNull();
  });

  test("Undo is a change on the stored board, so another tab's newer task survives it", () => {
    const { kv } = seeded();
    const a = tab(kv);
    const b = tab(kv);
    a.deleteTask(X);
    b.addTask("b", null);
    a.toasts[0]!.undo!();
    const tasks = stored(kv).tasks;
    expect(titles(tasks)).toEqual(["b", "x"]);
    expect(tasks.every((t) => t.deletedAt === null)).toBe(true);
  });

  test("project delete moves its tasks to Inbox, leaves the view, and Undo restores both", () => {
    const work = makeProject({ id: P, name: "Work" });
    const tasks = [makeTask({ id: X, projectId: P }), makeTask({ id: Y, projectId: P })];
    const { kv } = storage({ [KEYS.board]: boardText(tasks, [work]) });
    const s = tab(kv);
    s.setView(P);
    s.deleteProject(P);
    expect(s.prefs.view).toBe("all");
    expect(storedPrefs(kv).view).toBe("all");
    expect(stored(kv).tasks.map((t) => t.projectId)).toEqual([INBOX_ID, INBOX_ID]);
    expect(s.toasts[0]!.text).toBe(MSG.projectDeleted);
    s.toasts[0]!.undo!();
    const doc = stored(kv);
    expect(doc.projects.find((p) => p.id === P)!.deletedAt).toBeNull();
    expect(doc.tasks.map((t) => t.projectId)).toEqual([P, P]);
  });

  test("toasts stack, each on its own timer", () => {
    const { kv } = storage({
      [KEYS.board]: boardText([makeTask({ id: X }), makeTask({ id: Y })]),
    });
    const s = tab(kv);
    s.deleteTask(X);
    vi.advanceTimersByTime(3000);
    s.deleteTask(Y);
    expect(s.toasts).toHaveLength(2);
    vi.advanceTimersByTime(2000);
    expect(s.toasts).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(s.toasts).toEqual([]);
  });
});

describe("storage failures", () => {
  test("a full store sets storageFull and leaves the board; the next good commit clears it", () => {
    const { kv, failWith } = storage();
    const s = tab(kv);
    s.addTask("kept", null);
    const before = kv.dump()[KEYS.board];
    failWith(failSet(KEYS.board, quota));
    expect(s.addTask("lost", null)).toBe(false);
    expect(s.storageFull).toBe(true);
    expect(titles([...s.board.tasks.values()])).toEqual(["kept"]);
    expect(kv.dump()[KEYS.board]).toBe(before);
    failWith(() => null);
    expect(s.addTask("saved", null)).toBe(true);
    expect(s.storageFull).toBe(false);
  });

  test("a probe hitting the quota is not blocked: the first commit reports full", () => {
    const { kv, failWith } = storage();
    failWith((op) => (op === "set" ? quota() : null));
    const s = tab(kv);
    expect(s.readonly).toBeNull();
    expect(s.addTask("a", null)).toBe(false);
    expect(s.storageFull).toBe(true);
  });

  test("a write refused for another reason turns the board read-only (blocked)", () => {
    const { kv, failWith } = storage();
    const s = tab(kv);
    failWith(failSet(KEYS.board, () => new DOMException("denied", "SecurityError")));
    expect(s.addTask("a", null)).toBe(false);
    expect(s.readonly).toEqual({ reason: "blocked", download: null });
    expect(s.canEdit).toBe(false);
  });

  test("localStorage that throws on access gives a blocked, read-only board", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    setActivePinia(createPinia());
    const s = useBoardStore();
    s.init({ now: () => clock, uuid, persist: async () => false });
    expect(s.readonly).toEqual({ reason: "blocked", download: null });
    expect(s.damaged).toEqual([]);
    expect(s.addTask("a", null)).toBe(false);
  });

  test("a blocked board without an Inbox record keeps the Inbox view and label", () => {
    const work = makeProject({ id: P, name: "Work" });
    const noInbox = JSON.stringify({ schemaVersion: 2, projects: [work], tasks: [], purged: [] });
    const { kv, failWith } = storage({
      [KEYS.board]: noInbox,
      [KEYS.prefs]: prefsText({ view: INBOX_ID }),
    });
    failWith(failSet(KEYS.probe, () => new DOMException("denied", "SecurityError")));
    const s = tab(kv);
    expect(s.readonly?.reason).toBe("blocked");
    expect(s.board.projects.has(INBOX_ID)).toBe(false);
    expect(s.prefs.view).toBe(INBOX_ID);
    expect(s.viewLabel).toBe("Inbox");
  });

  test("an invalid change toasts saveFailed for 5000 ms without Undo", () => {
    const { kv } = storage();
    const s = tab(kv);
    expect(s.renameProject(INBOX_ID, "Home")).toBe(MSG.saveFailed);
    expect(s.toasts).toEqual([{ id: expect.any(Number), text: MSG.saveFailed }]);
    vi.advanceTimersByTime(5000);
    expect(s.toasts).toEqual([]);
  });

  test("an unreadable stored board met by a commit reloads through the load path", () => {
    const { kv } = storage();
    const s = tab(kv);
    s.addTask("a", null);
    kv.set(KEYS.board, "{oops");
    expect(s.addTask("b", null)).toBe(false);
    expect(s.damaged).toHaveLength(1);
    expect(kv.dump()[s.damaged[0]!]).toBe("{oops");
    expect(s.board.tasks.size).toBe(0);
  });
});

describe("due through editTask", () => {
  test("an impossible date is refused and writes nothing; a real one is saved", () => {
    const { kv } = storage();
    const s = tab(kv);
    s.addTask("x", null);
    const id = [...s.board.tasks.keys()][0]!;
    const set = vi.spyOn(kv, "set");
    expect(s.editTask(id, { due: "2026-02-30" })).toBe(false);
    expect(boardWrites(set)).toBe(0);
    expect(s.editTask(id, { due: "2026-12-15" })).toBe(true);
    expect(s.board.tasks.get(id)?.due).toBe("2026-12-15");
    expect(s.editTask(id, { due: null })).toBe(true);
    expect(s.board.tasks.get(id)?.due).toBeNull();
  });
});

describe("read-only", () => {
  const NEWER = newerDocText();

  test("a newer stored board: no edits, Export returns the stored text and keeps the reminder", () => {
    const { kv } = storage({ [KEYS.board]: NEWER });
    const s = tab(kv);
    expect(s.readonly?.reason).toBe("newer");
    expect(s.canEdit).toBe(false);
    const set = vi.spyOn(kv, "set");
    expect(s.addTask("a", null)).toBe(false);
    // Named apart from an export: Import refuses the stored text, so it must not look like one.
    expect(s.exportData()).toEqual({ filename: "prune-stored-2026-12-01.json", json: NEWER });
    expect(s.readonlyDownload()).toEqual({ filename: "prune-stored-2026-12-01.json", text: NEWER });
    expect(set).not.toHaveBeenCalled();
    expect(s.prefs.lastExportAt).toBeNull();
    expect(kv.dump()[KEYS.board]).toBe(NEWER);
  });

  test("a tab that hears a newer board in storage goes read-only and writes nothing", () => {
    const { kv } = storage();
    const s = tab(kv);
    expect(s.addTask("mine", null)).toBe(true);
    kv.set(KEYS.board, NEWER);
    const set = vi.spyOn(kv, "set");
    s.onStorage({ key: KEYS.board });
    expect(s.readonly?.reason).toBe("newer");
    expect(s.editTask(Object.keys(Object.fromEntries(s.board.tasks))[0] ?? X, { title: "x" })).toBe(
      false,
    );
    expect(boardWrites(set)).toBe(0);
    expect(kv.dump()[KEYS.board]).toBe(NEWER);
  });

  test("readonlyDownload is null when not read-only", () => {
    expect(tab(storage().kv).readonlyDownload()).toBeNull();
  });

  /** A stored board whose safety copy can't be written: one task is kept, one is dropped. */
  const salvaged = boardText([makeTask({ id: X, title: "kept" }), makeTask({ id: Y, title: "" })]);
  function copyFailed(raw: string) {
    const { kv, failWith } = storage({ [KEYS.board]: raw });
    failWith(failSet(damagedKey(T0), quota));
    const s = tab(kv);
    expect(s.readonly?.reason).toBe("copy-failed");
    return { kv, s };
  }

  test("after a failed safety copy, Export saves the recovered tasks as an export and writes nothing", () => {
    const { kv, s } = copyFailed(salvaged);
    const set = vi.spyOn(kv, "set");
    const out = s.exportData();
    expect(out.filename).toBe("prune-2026-12-01.json");
    const imported = parseImport(out.json, out.json.length, T0);
    expect(imported.ok).toBe(true);
    expect(imported.ok && imported.doc.tasks.map((t) => t.id)).toEqual([X]);
    expect(set).not.toHaveBeenCalled();
    expect(s.prefs.lastExportAt).toBeNull();
  });

  test("after a failed safety copy of unreadable text, Export saves that text as it is", () => {
    const { s } = copyFailed("{oops");
    expect(s.exportData()).toEqual({ filename: "prune-stored-2026-12-01.json", json: "{oops" });
  });

  test("after a failed safety copy, Download your data still saves the stored text", () => {
    const { s } = copyFailed(salvaged);
    expect(s.readonlyDownload()).toEqual({
      filename: "prune-stored-2026-12-01.json",
      text: salvaged,
    });
  });
});

describe("export reminder", () => {
  const live = boardText([makeTask()]);

  test.each([
    ["no live task", boardText([makeTask({ deletedAt: iso(T0) })]), null, null],
    ["never exported", live, null, "Not exported yet"],
    ["exported 8 days ago", live, iso(T0 - 8 * DAY), "Last export 8 days ago"],
    ["exported 1 day ago", live, iso(T0 - DAY), null],
    ["exported exactly 7 x 24 h ago", live, iso(T0 - 7 * DAY), null],
  ])("%s", (_, board, lastExportAt, want) => {
    const { kv } = storage({ [KEYS.board]: board, [KEYS.prefs]: prefsText({ lastExportAt }) });
    expect(tab(kv).exportReminder).toBe(want);
  });

  test("Export returns the board's export, records lastExportAt and clears the reminder", () => {
    const { kv } = storage({ [KEYS.board]: live });
    const s = tab(kv);
    expect(s.exportData()).toEqual(exportDoc(s.board, T0));
    expect(storedPrefs(kv).lastExportAt).toBe(iso(T0));
    expect(s.exportReminder).toBeNull();
  });
});

describe("tasks", () => {
  test("addTask goes to Todo of Inbox in the all view, else of the viewed project", () => {
    const { kv } = storage({ [KEYS.board]: boardText([], [makeProject({ id: P, name: "Work" })]) });
    const s = tab(kv);
    expect(s.addTask("p1 call the bank", 3)).toBe(true);
    s.setView(P);
    expect(s.addTask("plan", 2)).toBe(true);
    const [first, second] = stored(kv).tasks;
    expect(first).toMatchObject({ title: "call the bank", priority: 1, projectId: INBOX_ID });
    expect(first).toMatchObject({ status: "todo", createdAt: iso(T0) });
    expect(second).toMatchObject({ title: "plan", priority: 2, projectId: P, status: "todo" });
  });

  test("addTask returns false and writes nothing for an empty title", () => {
    const { kv } = storage();
    const s = tab(kv);
    const set = vi.spyOn(kv, "set");
    expect(s.addTask("p1   ", null)).toBe(true); // "p1" alone is a title, not a prefix
    expect(s.addTask("   ", null)).toBe(false);
    expect(s.addTask("p1 ", 2)).toBe(true);
    expect(boardWrites(set)).toBe(2);
  });

  test("persist is called once across two addTask calls, and its answer is stored", async () => {
    const { kv } = storage();
    const persist = vi.fn(async () => true);
    const s = tab(kv, persist);
    s.addTask("a", null);
    s.addTask("b", null);
    await settle();
    s.addTask("c", null);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(s.prefs.persisted).toBe(true);
    expect(storedPrefs(kv).persisted).toBe(true);
  });

  test("a rejected persist() is stored as false", async () => {
    const { kv } = storage();
    const s = tab(kv, () => Promise.reject(new Error("no")));
    s.addTask("a", null);
    await settle();
    expect(s.prefs.persisted).toBe(false);
    expect(storedPrefs(kv).persisted).toBe(false);
  });

  test("editTask refuses an invalid title without writing, and saves a valid one", () => {
    const { kv } = storage({ [KEYS.board]: boardText([makeTask({ id: X, title: "old" })]) });
    const s = tab(kv);
    const set = vi.spyOn(kv, "set");
    expect(s.editTask(X, { title: "  " })).toBe(false);
    expect(s.editTask(X, { title: "y".repeat(201) })).toBe(false);
    expect(set).not.toHaveBeenCalled();
    expect(s.toasts).toEqual([]);
    expect(s.editTask(X, { title: " new ", body: "notes" })).toBe(true);
    expect(stored(kv).tasks[0]).toMatchObject({ title: "new", body: "notes" });
  });

  test("moveTask, the columns and the toolbar counts", () => {
    const tasks = [makeTask({ id: X, title: "x" }), makeTask({ id: Y, title: "y" })];
    const { kv } = storage({ [KEYS.board]: boardText(tasks) });
    const s = tab(kv);
    s.moveTask(X, "doing");
    s.moveTask(Y, "done");
    expect(titles(s.columns.doing)).toEqual(["x"]);
    expect(titles(s.columns.done)).toEqual(["y"]);
    expect(s.columns.todo).toEqual([]);
    expect(s.openCount).toBe(1);
    expect(s.doneThisWeekCount).toBe(1);
    expect(stored(kv).tasks.find((t) => t.id === Y)!.completedAt).toBe(iso(T0));
  });

  test("purgeDeleted removes deleted records, and pendingPurge counts them", () => {
    const { kv } = storage({
      [KEYS.board]: boardText(
        [makeTask({ id: X, deletedAt: iso(T0) }), makeTask({ id: Y })],
        [makeProject({ id: P, deletedAt: iso(T0) })],
      ),
    });
    const s = tab(kv);
    expect(s.pendingPurge).toEqual({ tasks: 1, projects: 1 });
    s.purgeDeleted();
    expect(s.pendingPurge).toEqual({ tasks: 0, projects: 0 });
    expect(stored(kv).tasks.map((t) => t.id)).toEqual([Y]);
    expect(stored(kv).projects.map((p) => p.id)).toEqual([INBOX_ID]);
    expect(
      stored(kv)
        .purged.map((e) => e.id)
        .sort(),
    ).toEqual([X, P].sort());
  });

  test("the purge confirmation says an edit from another device brings a record back only with sync on", () => {
    expect(
      MSG.confirmPurge(2, 1, true).endsWith(
        "A task edited on another device after this comes back.",
      ),
    ).toBe(true);
    expect(MSG.confirmPurge(2, 1, false)).not.toContain("another device");
  });
});

describe("a lost race", () => {
  test("shows a notice and reloads, so the edit is not dropped silently", () => {
    const base = storage({ [KEYS.board]: boardText([]) }).kv;
    let racing = false;
    const kv: TestKV = {
      ...base,
      get(k) {
        if (racing && k === KEYS.board) {
          base.set(KEYS.board, boardText([makeTask({ id: uuid(), title: "from another tab" })]));
        }
        return base.get(k);
      },
    };
    const s = tab(kv);
    racing = true;
    expect(s.addTask("mine", null)).toBe(false);
    expect(s.toasts.map((t) => t.text)).toEqual([MSG.conflict]);
    expect(titles([...s.board.tasks.values()])).toEqual(["from another tab"]);
    vi.advanceTimersByTime(5000);
    expect(s.toasts).toEqual([]);
  });
});

describe("projects", () => {
  test("two live projects with the same name are listed, either can be renamed away and deleted", () => {
    const { kv } = storage({
      [KEYS.board]: boardText(
        [makeTask({ id: Y, projectId: P }), makeTask({ id: uuid(), projectId: X })],
        [makeProject({ id: P, name: "Work" }), makeProject({ id: X, name: "work" })],
      ),
    });
    const s = tab(kv);
    expect(s.liveProjects.map((p) => p.id)).toEqual([P, X]);
    expect(s.renameProject(X, "Other")).toBeNull();
    expect(s.liveProjects.map((p) => p.name)).toEqual(["Other", "Work"]);
    s.deleteProject(P);
    expect(s.liveProjects.map((p) => p.id)).toEqual([X]);
    expect(
      stored(kv)
        .tasks.map((t) => t.projectId)
        .sort(),
    ).toEqual([INBOX_ID, X].sort());
  });

  test("addProject validates, then creates the project and switches the view to it", () => {
    const { kv } = storage();
    const s = tab(kv);
    expect(s.addProject(" ")).toBe(MSG.nameEmpty);
    expect(s.addProject("Work")).toBeNull();
    const id = s.liveProjects[0]!.id;
    expect(s.liveProjects.map((p) => p.name)).toEqual(["Work"]);
    expect(s.prefs.view).toBe(id);
    expect(storedPrefs(kv).view).toBe(id);
    expect(s.viewLabel).toBe("Work");
    expect(s.addProject("work")).toBe(MSG.nameTaken);
  });

  test("addProject on a full store returns saveFailed and keeps the view", () => {
    const { kv, failWith } = storage();
    const s = tab(kv);
    failWith(failSet(KEYS.board, quota));
    expect(s.addProject("Work")).toBe(MSG.saveFailed);
    expect(s.prefs.view).toBe("all");
    expect(s.liveProjects).toEqual([]);
  });

  test("renameProject validates, then renames", () => {
    const { kv } = storage({
      [KEYS.board]: boardText(
        [],
        [makeProject({ id: P, name: "Work" }), makeProject({ id: X, name: "Home" })],
      ),
    });
    const s = tab(kv);
    expect(s.renameProject(P, "home")).toBe(MSG.nameTaken);
    expect(s.renameProject(P, "Job")).toBeNull();
    expect(stored(kv).projects.find((p) => p.id === P)!.name).toBe("Job");
  });
});

describe("import", () => {
  const file = exportDoc(boardOf([makeTask({ id: X, title: "from file" })]), T0).json;

  test("an invalid file returns importInvalid and changes nothing", () => {
    const { kv } = storage();
    const s = tab(kv);
    const set = vi.spyOn(kv, "set");
    expect(s.importData("nope", 4)).toBe(MSG.importInvalid);
    expect(set).not.toHaveBeenCalled();
    expect(s.board.tasks.size).toBe(0);
  });

  test("a valid import writes once, toasts the counts, and its Undo removes the task", () => {
    const { kv } = storage();
    const s = tab(kv);
    const set = vi.spyOn(kv, "set");
    expect(s.importData(file, file.length)).toBeNull();
    expect(boardWrites(set)).toBe(1);
    expect(s.toasts[0]!.text).toBe("Imported: 1 added, 0 updated.");
    expect(s.columns.todo.map((t) => t.id)).toEqual([X]);
    s.toasts[0]!.undo!();
    expect(s.board.tasks.has(X)).toBe(false);
    // This device only: no tombstone, no purge entry.
    expect(stored(kv).tasks).toEqual([]);
    expect(stored(kv).purged).toEqual([]);
  });

  test("a purged record comes back on import; Undo restores the old entry, and a re-import adds it again", () => {
    const { kv } = storage({
      [KEYS.board]: JSON.stringify({ ...toDoc(boardOf([])), purged: [{ id: X, at: iso(T0) }] }),
    });
    const s = tab(kv);
    const before = stored(kv);
    clock = T0 + HOUR;
    expect(s.importData(file, file.length)).toBeNull();
    expect(s.toasts[0]!.text).toBe("Imported: 1 added, 0 updated.");
    expect(stored(kv).tasks.map((t) => [t.id, t.updatedAt])).toEqual([[X, iso(T0 + HOUR)]]);
    expect(stored(kv).purged).toEqual([]);

    clock = T0 + 2 * HOUR;
    s.toasts[0]!.undo!();
    expect(stored(kv)).toEqual(before);

    expect(s.importData(file, file.length)).toBeNull();
    expect(s.toasts.at(-1)!.text).toBe("Imported: 1 added, 0 updated.");
    expect(s.board.tasks.has(X)).toBe(true);
  });

  test("the import toast lasts 10000 ms", () => {
    const s = tab(storage().kv);
    s.importData(file, file.length);
    vi.advanceTimersByTime(9999);
    expect(s.toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(s.toasts).toEqual([]);
  });

  test("an import that can't be saved returns saveFailed and shows no import toast", () => {
    const { kv, failWith } = storage();
    const s = tab(kv);
    failWith(failSet(KEYS.board, quota));
    expect(s.importData(file, file.length)).toBe(MSG.saveFailed);
    expect(s.toasts).toEqual([]);
    expect(s.storageFull).toBe(true);
  });
});

describe("damaged data", () => {
  test("listed on load; deleted only after a download in this session", () => {
    const { kv } = storage({ [KEYS.board]: "{oops" });
    const s = tab(kv);
    const key = damagedKey(T0);
    expect(s.damaged).toEqual([key]);
    s.deleteDamaged(key);
    expect(kv.dump()[key]).toBe("{oops");
    expect(s.downloadDamaged(key)).toEqual({
      filename: "prune-damaged-2026-12-01.json",
      text: "{oops",
    });
    expect(s.downloadedDamaged.has(key)).toBe(true);
    s.deleteDamaged(key);
    expect(kv.dump()[key]).toBeUndefined();
    expect(s.damaged).toEqual([]);
  });

  test("a key that is not a damaged copy is never touched", () => {
    const { kv } = storage({ [KEYS.board]: "{oops" });
    const s = tab(kv);
    s.addTask("keep me", null);
    const before = kv.dump()[KEYS.board];
    expect(before).toContain("keep me");
    s.downloadedDamaged.add(KEYS.board);
    s.deleteDamaged(KEYS.board);
    expect(kv.dump()[KEYS.board]).toBe(before);
    expect(s.downloadDamaged(KEYS.board)).toBeNull();
    expect(s.downloadedDamaged.has(KEYS.board)).toBe(true);
  });

  test("a copy that vanished without this tab hearing of it downloads nothing", () => {
    const { kv } = storage({ [KEYS.board]: "{oops" });
    const s = tab(kv);
    const key = damagedKey(T0);
    kv.remove(key);
    expect(s.downloadDamaged(key)).toBeNull();
    expect(s.downloadedDamaged.has(key)).toBe(false);
  });

  test("a copy deleted in another tab leaves this tab's list on the storage event", () => {
    const { kv } = storage({ [KEYS.board]: "{oops" });
    const a = tab(kv);
    const b = tab(kv);
    const key = damagedKey(T0);
    expect(b.damaged).toEqual([key]);
    b.downloadDamaged(key);
    a.downloadDamaged(key);
    a.deleteDamaged(key);
    b.onStorage({ key });
    expect(b.damaged).toEqual([]);
    expect(b.downloadedDamaged.has(key)).toBe(false);
  });
});

const kv_has = (kv: KV, key: string) => kv.get(key) !== null;

describe("import hold", () => {
  const file = exportDoc(boardOf([makeTask({ id: X, title: "from file" })]), T0).json;
  const syncOn = (kv: KV) => writeMarker(kv, { v: 1, boardId: "0".repeat(26), state: "on" });

  test("with sync on, an import holds pushes for 12 s and Undo releases the hold once", () => {
    const { kv } = storage();
    syncOn(kv);
    const s = tab(kv);
    expect(s.importData(file, file.length)).toBeNull();
    expect(Number(kv.get(KEYS.pushHold))).toBeGreaterThanOrEqual(Date.now() + 12_000 - 50);
    expect(Number(kv.get(KEYS.pushHold))).toBeLessThanOrEqual(Date.now() + 12_000 + 50);
    const undo = s.toasts[0]!.undo!;
    undo();
    expect(kv.get(KEYS.pushHold)).toBeNull();
    kv.set(KEYS.pushHold, "123");
    undo();
    expect(kv.get(KEYS.pushHold)).toBe("123");
  });

  test("an Undo that loses every race leaves the import and its hold", () => {
    const base = storage();
    syncOn(base.kv);
    const s = tab(base.kv);
    expect(s.importData(file, file.length)).toBeNull();
    const undo = s.toasts[0]!.undo!;
    let racing = true;
    let n = 0;
    const get = base.kv.get.bind(base.kv);
    base.kv.get = (k: string) => {
      if (racing && k === KEYS.board) {
        base.kv.set(KEYS.board, boardText([makeTask({ id: uuid(), title: `race${++n}` })]));
      }
      return get(k);
    };
    undo();
    racing = false;
    expect(kv_has(base.kv, KEYS.pushHold)).toBe(true);
  });

  test("an import that cannot be saved leaves no hold", () => {
    const { kv, failWith } = storage();
    syncOn(kv);
    const s = tab(kv);
    failWith(failSet(KEYS.board, quota));
    expect(s.importData(file, file.length)).toBe(MSG.saveFailed);
    expect(kv.get(KEYS.pushHold)).toBeNull();
  });

  test("without the sync marker no hold key is written", () => {
    const { kv } = storage();
    const s = tab(kv);
    s.importData(file, file.length);
    expect(kv.get(KEYS.pushHold)).toBeNull();
  });
});

describe("sync hooks", () => {
  const remoteWith = (title: string): BoardDoc => toDoc(boardOf([makeTask({ id: Y, title })]));

  test("mergeRemote reports changed, notifies once, and unchanged writes nothing", () => {
    const { kv } = storage({ [KEYS.board]: boardText([makeTask({ id: X, title: "x" })]) });
    const s = tab(kv);
    const cb = vi.fn();
    s.onLocalChange(cb);
    expect(s.mergeRemote(remoteWith("r"))).toEqual({ kind: "changed" });
    expect(titles(stored(kv).tasks)).toEqual(["r", "x"]);
    expect(cb).toHaveBeenCalledTimes(1);
    const before = kv.dump()[KEYS.board];
    const set = vi.spyOn(kv, "set");
    expect(s.mergeRemote(remoteWith("r"))).toEqual({ kind: "unchanged" });
    expect(boardWrites(set)).toBe(0);
    expect(kv.dump()[KEYS.board]).toBe(before);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test("a full store from the user's own edit still sets storageFull; a merge that fits does not clear it", () => {
    const { kv, failWith } = storage({ [KEYS.board]: boardText([]) });
    const s = tab(kv);
    failWith(failSet(KEYS.board, quota));
    expect(s.addTask("lost", null)).toBe(false);
    expect(s.storageFull).toBe(true);
    failWith(() => null);
    expect(s.mergeRemote(remoteWith("r"))).toEqual({ kind: "changed" });
    expect(s.storageFull).toBe(true);
    expect(s.addTask("saved", null)).toBe(true);
    expect(s.storageFull).toBe(false);
  });

  test("mergeRemote says unchanged when another tab already stored what it brings", () => {
    const { kv } = storage({ [KEYS.board]: boardText([makeTask({ id: X, title: "x" })]) });
    const first = tab(kv);
    const second = tab(kv); // a second tab on the same storage, with no storage event yet
    expect(second.mergeRemote(remoteWith("r"))).toEqual({ kind: "changed" });
    // `first` still shows the old board, so it tries; storage already holds the remote.
    expect(first.mergeRemote(remoteWith("r"))).toEqual({ kind: "unchanged" });
    expect(titles(stored(kv).tasks)).toEqual(["r", "x"]);
  });

  test("mergeRemote failures: readonly, full, blocked", () => {
    const ro = storage({
      [KEYS.board]: JSON.stringify({ ...toDoc(boardOf([])), schemaVersion: SCHEMA_VERSION + 97 }),
    });
    expect(tab(ro.kv).mergeRemote(remoteWith("r"))).toEqual({ kind: "failed", reason: "readonly" });

    const full = storage({ [KEYS.board]: boardText([]) });
    const f = tab(full.kv);
    full.failWith(failSet(KEYS.board, quota));
    expect(f.mergeRemote(remoteWith("r"))).toEqual({ kind: "failed", reason: "full" });
    expect(f.board.tasks.size).toBe(0);
    // The user changed nothing: no "your last change wasn't saved" banner.
    expect(f.storageFull).toBe(false);

    const blocked = storage({ [KEYS.board]: boardText([]) });
    const b = tab(blocked.kv);
    blocked.failWith(failSet(KEYS.board, () => new DOMException("no", "SecurityError")));
    expect(b.mergeRemote(remoteWith("r"))).toEqual({ kind: "failed", reason: "blocked" });
  });

  test("a lost race is reload without a toast; a user edit under it still toasts", () => {
    const base = storage({ [KEYS.board]: boardText([]) }).kv;
    let racing = false;
    const kv: TestKV = {
      ...base,
      get(k) {
        if (racing && k === KEYS.board) {
          base.set(KEYS.board, boardText([makeTask({ id: uuid(), title: "from another tab" })]));
        }
        return base.get(k);
      },
    };
    const s = tab(kv);
    racing = true;
    expect(s.mergeRemote(remoteWith("r"))).toEqual({ kind: "failed", reason: "reload" });
    expect(s.toasts).toEqual([]);
    expect(s.addTask("mine", null)).toBe(false);
    expect(s.toasts.map((t) => t.text)).toEqual([MSG.conflict]);
  });

  test("onLocalChange fires for a local edit and a changed board from another tab, not for probes", () => {
    const { kv } = storage({ [KEYS.board]: boardText([]) });
    const s = tab(kv);
    const cb = vi.fn();
    const off = s.onLocalChange(cb);
    s.addTask("a", null);
    expect(cb).toHaveBeenCalledTimes(1);
    s.onStorage({ key: KEYS.probe });
    expect(cb).toHaveBeenCalledTimes(1);
    kv.set(KEYS.board, boardText([makeTask({ id: Y, title: "other" })]));
    s.onStorage({ key: KEYS.board });
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    s.addTask("b", null);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  test("docSnapshot equals the board's document and shares nothing with it", () => {
    const { kv } = storage({ [KEYS.board]: boardText([makeTask({ id: X, title: "x" })]) });
    const s = tab(kv);
    const snap = s.docSnapshot();
    expect(snap).toEqual(toDoc(s.board));
    snap.tasks[0]!.title = "changed";
    expect(s.board.tasks.get(X)!.title).toBe("x");
  });
});

describe("today", () => {
  const MIN = 60_000;
  function dayTab(
    deviceNow: () => number = () => Date.now(),
    now: () => number = () => Date.now(),
  ) {
    setActivePinia(createPinia());
    const store = useBoardStore();
    store.init({ kv: memoryKV(), now, uuid, deviceNow });
    return store;
  }

  test("today is the local date of the device clock, not of the sync-corrected clock", () => {
    vi.setSystemTime(Date.parse("2026-12-14T12:00:00+02:00"));
    const s = dayTab(
      () => Date.now(),
      () => Date.now() + 36 * HOUR,
    );
    expect(s.today).toBe("2026-12-14");
  });

  test("the midnight timer moves today without a reload (Tallinn)", () => {
    vi.setSystemTime(Date.parse("2026-12-14T23:59:30+02:00"));
    const s = dayTab();
    const stop = s.startDayClock();
    vi.advanceTimersByTime(29_999);
    expect(s.today).toBe("2026-12-14");
    vi.advanceTimersByTime(1001);
    expect(s.today).toBe("2026-12-15");
    vi.advanceTimersByTime(24 * HOUR);
    expect(s.today).toBe("2026-12-16");
    stop();
  });

  test("the timer never waits more than a minute", () => {
    vi.setSystemTime(Date.parse("2026-12-14T19:00:00+02:00"));
    const s = dayTab();
    const stop = s.startDayClock();
    expect(vi.getTimerCount()).toBe(1);
    vi.setSystemTime(Date.parse("2026-12-15T00:00:10+02:00"));
    vi.advanceTimersByTime(MIN);
    expect(s.today).toBe("2026-12-15");
    stop();
  });

  test("a 23-hour day (Los Angeles) still lands on the right date", () => {
    withTz("America/Los_Angeles", () => {
      vi.setSystemTime(Date.parse("2026-03-08T00:30:00-08:00"));
      const s = dayTab();
      expect(s.today).toBe("2026-03-08");
      const stop = s.startDayClock();
      for (let i = 0; i < 22.5 * 60; i++) vi.advanceTimersByTime(MIN);
      expect(s.today).toBe("2026-03-09");
      stop();
    });
  });

  test("a timer that slept: onVisible corrects today, the late timer then changes nothing", () => {
    vi.setSystemTime(Date.parse("2026-12-14T12:00:00+02:00"));
    const s = dayTab();
    const stop = s.startDayClock();
    vi.setSystemTime(Date.parse("2026-12-15T09:00:00+02:00"));
    expect(s.today).toBe("2026-12-14");
    s.onVisible();
    expect(s.today).toBe("2026-12-15");
    expect(s.refreshToday()).toBe(false);
    vi.advanceTimersByTime(MIN);
    expect(s.today).toBe("2026-12-15");
    stop();
  });

  test("stop leaves no timer", () => {
    vi.setSystemTime(Date.parse("2026-12-14T12:00:00+02:00"));
    const s = dayTab();
    s.startDayClock()();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the daily reminder", () => {
  const DAY1 = Date.parse("2026-12-15T10:00:00+02:00");
  const tz = (d: string | null, over: Partial<Task> = {}) => makeTask({ due: d, ...over });

  function fakeDesktop(permission: DesktopPermission = "granted") {
    const d = {
      perm: permission as DesktopPermission,
      permission: vi.fn(() => d.perm),
      request: vi.fn(async (): Promise<DesktopPermission> => d.next),
      next: "granted" as DesktopPermission,
      show: vi.fn((_text: string, _tag: string) => true),
    };
    return d;
  }

  function remTab(kv: KV, desktop = fakeDesktop(), prefs: Partial<Prefs> = {}) {
    if (Object.keys(prefs).length > 0) kv.set(KEYS.prefs, JSON.stringify(prefs));
    setActivePinia(createPinia());
    const s = useBoardStore();
    s.init({ kv, now: () => Date.now(), uuid, deviceNow: () => Date.now(), desktop });
    return { s, desktop };
  }

  const withTasks = (tasks: Task[], extra: Record<string, string> = {}) =>
    storage({ [KEYS.board]: boardText(tasks), ...extra });

  beforeEach(() => vi.setSystemTime(DAY1));

  test.each([
    [[tz("2026-12-15"), tz("2026-12-15"), tz("2026-12-15")], "3 tasks due today"],
    [[tz("2026-12-15")], "1 task due today"],
    [
      [tz("2026-12-15"), tz("2026-12-15"), tz("2026-12-15"), tz("2026-12-01"), tz("2026-12-14")],
      "3 tasks due today, 2 overdue",
    ],
    [[tz("2026-12-14"), tz("2026-12-01")], "2 tasks overdue"],
    [[tz("2026-12-14")], "1 task overdue"],
  ])("says the counts once a local day (%#)", (tasks, text) => {
    const { kv } = withTasks(tasks);
    const { s } = remTab(kv);
    s.remindIfDue();
    expect(s.dueNotice).toBe(text);
    expect(storedPrefs(kv).remindedOn).toBe("2026-12-15");
    s.dismissDueNotice();
    s.remindIfDue();
    expect(s.dueNotice).toBeNull();
  });

  test("nothing due and nothing overdue: no notice, remindedOn untouched", () => {
    const { kv } = withTasks([tz(null), tz("2026-12-16")]);
    const { s } = remTab(kv);
    s.remindIfDue();
    expect(s.dueNotice).toBeNull();
    expect(storedPrefs(kv).remindedOn).toBeUndefined();
  });

  test("counts skip done and deleted tasks, and include every project, a deleted one too", () => {
    const gone = makeProject({ name: "Gone", deletedAt: iso(T0) });
    const work = makeProject({ name: "Work" });
    const tasks = [
      tz("2026-12-15"),
      tz("2026-12-15", { status: "done", completedAt: iso(T0), startedAt: iso(T0) }),
      tz("2026-12-15", { deletedAt: iso(T0 + 1), updatedAt: iso(T0 + 1) }),
      tz("2026-12-15", { projectId: work.id }),
      tz("2026-12-15", { projectId: gone.id }),
    ];
    const { kv } = storage({ [KEYS.board]: boardText(tasks, [gone, work]) });
    const { s } = remTab(kv);
    s.setView(work.id);
    s.remindIfDue();
    expect(s.dueNotice).toBe("3 tasks due today");
  });

  test("a remindedOn of today or tomorrow shows nothing; two days ahead (a skewed clock) still shows", () => {
    for (const [on, shown] of [
      ["2026-12-15", false],
      ["2026-12-16", false],
      ["2026-12-17", true],
      ["2026-12-14", true],
    ] as const) {
      const { kv } = withTasks([tz("2026-12-15")]);
      const { s } = remTab(kv, fakeDesktop(), { remindedOn: on });
      s.remindIfDue();
      expect(s.dueNotice !== null, on).toBe(shown);
    }
  });

  test("a heartbeat inside one day never reminds; the tick that crosses midnight does", () => {
    vi.setSystemTime(Date.parse("2026-12-15T22:00:00+02:00"));
    const { kv } = withTasks([tz("2026-12-16")]);
    const { s } = remTab(kv);
    const stop = s.startDayClock();
    expect(s.dueNotice).toBeNull();
    // The user dates a task for today at 22:00 ...
    s.addTask("late", null);
    const id = [...s.board.tasks.keys()].find((k) => s.board.tasks.get(k)?.title === "late")!;
    s.editTask(id, { due: "2026-12-15" });
    vi.advanceTimersByTime(60 * 60_000);
    // ... and the heartbeats of the next hour leave it quiet.
    expect(s.dueNotice).toBeNull();
    vi.advanceTimersByTime(60 * 60_000);
    expect(s.today).toBe("2026-12-16");
    expect(s.dueNotice).toBe("1 task due today, 1 overdue");
    stop();
  });

  test("a new day replaces yesterday's notice, and dismiss does not clear remindedOn", () => {
    const { kv } = withTasks([tz("2026-12-15"), tz("2026-12-16")]);
    const { s } = remTab(kv);
    s.remindIfDue();
    expect(s.dueNotice).toBe("1 task due today");
    vi.setSystemTime(Date.parse("2026-12-16T09:00:00+02:00"));
    s.onVisible();
    expect(s.dueNotice).toBe("1 task due today, 1 overdue");
    s.dismissDueNotice();
    expect(s.dueNotice).toBeNull();
    expect(storedPrefs(kv).remindedOn).toBe("2026-12-16");
  });

  test("a read-only board never reminds", () => {
    const { kv } = storage({ [KEYS.board]: newerDocText() });
    const { s } = remTab(kv);
    expect(s.readonly?.reason).toBe("newer");
    s.remindIfDue();
    expect(s.dueNotice).toBeNull();
  });

  test("a read-only board that still shows its tasks never reminds", () => {
    // Blocked storage: the stored tasks are shown, nothing can be written.
    const { kv, failWith } = storage({ [KEYS.board]: boardText([tz("2026-12-15")]) });
    failWith((op, key) => (op === "set" && key === KEYS.probe ? new Error("denied") : null));
    const { s } = remTab(kv);
    expect(s.readonly?.reason).toBe("blocked");
    expect(s.board.tasks.size).toBe(1);
    s.remindIfDue();
    expect(s.dueNotice).toBeNull();
  });

  test("a new day with nothing due clears yesterday's notice", () => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const { s } = remTab(kv);
    s.remindIfDue();
    expect(s.dueNotice).toBe("1 task due today");
    const id = [...s.board.tasks.keys()][0]!;
    s.moveTask(id, "done");
    vi.setSystemTime(Date.parse("2026-12-16T09:00:00+02:00"));
    s.onVisible();
    expect(s.dueNotice).toBeNull();
  });

  test("Stop in one tab stops the desktop notification of every tab", () => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const b = remTab(kv, fakeDesktop("granted"), { remind: true }); // opened with reminders on
    const a = remTab(kv, fakeDesktop("granted"));
    expect(a.s.prefs.remind).toBe(true);
    void a.s.setDesktopReminder(false);
    expect(storedPrefs(kv).remind).toBe(false);
    b.s.remindIfDue();
    expect(b.s.dueNotice).toBe("1 task due today");
    expect(b.desktop.show).not.toHaveBeenCalled();
  });

  test("Remind me in one tab lets a tab opened before it notify", () => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const b = remTab(kv, fakeDesktop("granted"));
    expect(b.s.prefs.remind).toBe(false);
    kv.set(KEYS.prefs, JSON.stringify({ remind: true }));
    b.s.remindIfDue();
    expect(b.desktop.show).toHaveBeenCalledOnce();
  });

  test("once a day holds across tabs and across a failed prefs write", () => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const b = remTab(kv).s; // built before A shows
    const a = remTab(kv).s;
    a.remindIfDue();
    expect(a.dueNotice).not.toBeNull();
    b.remindIfDue();
    expect(b.dueNotice).toBeNull();

    const bad = withTasks([tz("2026-12-15")]);
    bad.failWith((op, key) => (op === "set" && key === KEYS.prefs ? new Error("denied") : null));
    const c = remTab(bad.kv).s;
    c.remindIfDue();
    expect(c.dueNotice).not.toBeNull();
    c.dismissDueNotice();
    c.remindIfDue();
    expect(c.dueNotice).toBeNull();
  });

  test("desktop: the same text with a per-day tag when opted in and granted", () => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const { s, desktop } = remTab(kv, fakeDesktop("granted"), { remind: true });
    s.remindIfDue();
    expect(desktop.show).toHaveBeenCalledOnce();
    expect(desktop.show).toHaveBeenCalledWith("1 task due today", "prune-due-2026-12-15");
  });

  test.each([
    ["revoked later", "denied", true],
    ["never asked", "default", true],
    ["not opted in", "granted", false],
  ] as const)("desktop: no notification when %s, the in-page notice stays", (_, perm, remind) => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const { s, desktop } = remTab(kv, fakeDesktop(perm), { remind });
    s.remindIfDue();
    expect(desktop.show).not.toHaveBeenCalled();
    expect(s.dueNotice).toBe("1 task due today");
  });

  test("desktop: show returning false does not stop the notice or throw", () => {
    const { kv } = withTasks([tz("2026-12-15")]);
    const d = fakeDesktop("granted");
    d.show.mockReturnValue(false);
    const { s } = remTab(kv, d, { remind: true });
    expect(() => s.remindIfDue()).not.toThrow();
    expect(s.dueNotice).toBe("1 task due today");
  });

  describe("setDesktopReminder", () => {
    test("asks for permission before anything is awaited", async () => {
      const { kv } = withTasks([]);
      const { s, desktop } = remTab(kv, fakeDesktop("default"));
      const p = s.setDesktopReminder(true);
      expect(desktop.request).toHaveBeenCalledTimes(1);
      expect(await p).toBe("on");
      expect(desktop.show).toHaveBeenCalledWith("Desktop reminders are on.", "prune-remind-on");
      expect(s.prefs.remind).toBe(true);
      expect(s.desktopOn).toBe(true);
    });

    test("blocked before asking: no request, remind stays off", async () => {
      const { kv } = withTasks([]);
      const { s, desktop } = remTab(kv, fakeDesktop("denied"));
      expect(await s.setDesktopReminder(true)).toBe("blocked");
      expect(desktop.request).not.toHaveBeenCalled();
      expect(s.prefs.remind).toBe(false);
    });

    test.each(["denied", "default"] as const)("a prompt answered %s is refused", async (answer) => {
      const { kv } = withTasks([]);
      const d = fakeDesktop("default");
      d.next = answer;
      const { s } = remTab(kv, d);
      expect(await s.setDesktopReminder(true)).toBe("refused");
      expect(s.prefs.remind).toBe(false);
      expect(d.show).not.toHaveBeenCalled();
    });

    test("a constructor that throws (Android): unsupported, remind stays off", async () => {
      const { kv } = withTasks([]);
      const d = fakeDesktop("default");
      d.show.mockReturnValue(false);
      const { s } = remTab(kv, d);
      expect(await s.setDesktopReminder(true)).toBe("unsupported");
      expect(s.prefs.remind).toBe(false);
    });

    test("no Notification at all: unsupported and the menu item is hidden", async () => {
      const { kv } = withTasks([]);
      const { s } = remTab(kv, fakeDesktop("unsupported"));
      expect(s.desktopSupported).toBe(false);
      expect(await s.setDesktopReminder(true)).toBe("unsupported");
    });

    test("off turns the preference off", async () => {
      const { kv } = withTasks([]);
      const { s } = remTab(kv, fakeDesktop("granted"), { remind: true });
      expect(await s.setDesktopReminder(false)).toBe("off");
      expect(storedPrefs(kv).remind).toBe(false);
    });
  });
});

describe("exportDue", () => {
  const dt = (due: string | null, over: Partial<Task> = {}) => makeTask({ due, ...over });

  test("null with no qualifying task; ignores done, deleted and undated", () => {
    const { kv } = storage({
      [KEYS.board]: boardText([
        dt(null),
        dt("2026-12-15", { status: "done", completedAt: iso(T0), startedAt: iso(T0) }),
        dt("2026-12-15", { deletedAt: iso(T0 + 1), updatedAt: iso(T0 + 1) }),
      ]),
    });
    const s = tab(kv);
    expect(s.dueExportCount).toBe(0);
    expect(s.exportDue()).toBeNull();
  });

  test("includes tasks of every project whatever the view; named by today's date", () => {
    const work = makeProject({ name: "Work" });
    const a = dt("2026-12-20", { title: "in inbox" });
    const b = dt("2026-12-18", { title: "in work", projectId: work.id });
    const { kv } = storage({ [KEYS.board]: boardText([a, b], [work]) });
    // The device clock names the file, not the injected board clock (a day behind here).
    vi.setSystemTime(T0 + DAY);
    const s = tab(kv);
    s.setView(work.id);
    const out = s.exportDue()!;
    expect(out.filename).toBe("prune-due-2026-12-02.ics");
    expect(out.text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(s.dueExportCount).toBe(2);
  });

  test("leaves lastExportAt and the export reminder alone", () => {
    const { kv } = storage({ [KEYS.board]: boardText([dt("2026-12-20")]) });
    const s = tab(kv);
    const reminder = s.exportReminder;
    const set = vi.spyOn(kv, "set");
    s.exportDue();
    expect(set).not.toHaveBeenCalled();
    expect(s.prefs.lastExportAt).toBeNull();
    expect(s.exportReminder).toBe(reminder);
  });
});
