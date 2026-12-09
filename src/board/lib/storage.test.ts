import { describe, expect, test, vi } from "vitest";
import { DAMAGED_PREFIX, KEYS, backupKey, damagedKey, listDamaged, type KV } from "./kv";
import {
  DEFAULT_PREFS,
  EPOCH,
  INBOX_ID,
  SCHEMA_VERSION,
  iso,
  toDoc,
  type BoardDoc,
  type Task,
} from "./model";
import { addTask, editTask } from "./ops";
import { parseBoardDoc } from "./schema";
import { MIGRATIONS } from "./migrations";
import { commit, loadBoard, loadPrefs, savePrefs, type Change } from "./storage";
import { DAY, T0, makeProject, makeTask, memoryKV, newerDocText } from "./test-fixtures";

type Fail = (op: "get" | "set" | "remove", key: string) => Error | null;

const X = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const Y = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INBOX = makeProject({ id: INBOX_ID, name: "Inbox" });

/** A seeded memoryKV whose failures are switched on later with `failWith`. */
function store(seed: Record<string, string> = {}) {
  let fail: Fail = () => null;
  const kv = memoryKV((op, key) => fail(op, key));
  for (const [k, v] of Object.entries(seed)) kv.set(k, v);
  return { kv, failWith: (f: Fail) => void (fail = f) };
}

const failOn =
  (op: "get" | "set" | "remove", key: string, err: () => Error): Fail =>
  (o, k) =>
    o === op && k === key ? err() : null;

const quota = () => new DOMException("The quota has been exceeded.", "QuotaExceededError");

function docText(
  tasks: Task[],
  schemaVersion: number = SCHEMA_VERSION,
  projects = [INBOX],
): string {
  return JSON.stringify({ schemaVersion, projects, tasks, purged: [] });
}

/** The doc in `prune:board`, asserted valid. */
function storedDoc(kv: KV & { dump(): Record<string, string> }): BoardDoc {
  const doc = parseBoardDoc(JSON.parse(kv.dump()[KEYS.board] ?? "null"));
  expect(doc).not.toBeNull();
  return doc!;
}

function loaded(kv: KV, now = T0) {
  const r = loadBoard(kv, now);
  if (r.kind !== "ok") throw new Error(`expected ok, got ${r.reason}`);
  return r;
}

const add =
  (id: string, title: string): Change =>
  (b, now) =>
    addTask(b, { id, projectId: INBOX_ID, title, priority: null }, now);

const toV1 = {
  0: (v: unknown) => ({ ...(v as object), schemaVersion: 1 }),
  1: MIGRATIONS[1]!,
  2: MIGRATIONS[2]!,
};
const V0 = docText([makeTask({ id: X, title: "Old" })], 0);

describe("kv keys", () => {
  test("damaged and backup keys; listDamaged lists damaged copies oldest first", () => {
    expect(damagedKey(T0)).toBe("prune:board:damaged:2026-12-01T09:00:00.000Z");
    expect(backupKey(0)).toBe("prune:board:backup:v0");
    const { kv } = store({
      [damagedKey(T0 + DAY)]: "b",
      [KEYS.board]: "x",
      [backupKey(0)]: "y",
      [damagedKey(T0)]: "a",
    });
    expect(listDamaged(kv)).toEqual([damagedKey(T0), damagedKey(T0 + DAY)]);
  });
});

describe("loadBoard", () => {
  test("missing board: a new board with only Inbox, nothing written", () => {
    const { kv } = store();
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "ok", raw: null, salvaged: 0 });
    expect([...r.board.projects.keys()]).toEqual([INBOX_ID]);
    expect(r.board.projects.get(INBOX_ID)).toMatchObject({ createdAt: EPOCH, updatedAt: EPOCH });
    expect(r.board.tasks.size).toBe(0);
    expect(kv.dump()).toEqual({});
  });

  test("a stored board with a non-epoch Inbox loads byte for byte and writes nothing", () => {
    const raw = docText([makeTask({ id: X })]);
    const { kv } = store({ [KEYS.board]: raw });
    const before = kv.dump();
    const r = loadBoard(kv, T0 + DAY);
    expect(r).toMatchObject({ kind: "ok", raw });
    expect(JSON.stringify(toDoc(r.board))).toBe(raw);
    expect(kv.dump()).toEqual(before);
  });

  test("a valid doc: ok, raw is the stored text, nothing written", () => {
    const raw = docText([makeTask({ id: X })]);
    const { kv } = store({ [KEYS.board]: raw });
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "ok", raw, salvaged: 0 });
    expect(JSON.stringify(toDoc(r.board))).toBe(raw);
    expect(kv.dump()).toEqual({ [KEYS.board]: raw });
  });

  test("a stored doc without Inbox loads with Inbox and writes nothing", () => {
    const raw = docText([makeTask({ id: X })], SCHEMA_VERSION, []);
    const { kv } = store({ [KEYS.board]: raw });
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "ok", raw, salvaged: 0 });
    expect(r.board.projects.get(INBOX_ID)).toMatchObject({
      deletedAt: null,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    });
    expect([...r.board.tasks.keys()]).toEqual([X]);
    expect(kv.dump()).toEqual({ [KEYS.board]: raw });
  });

  test("unparseable text: quarantined, then a new board with only Inbox is stored", () => {
    const { kv } = store({ [KEYS.board]: "{oops" });
    const r = loadBoard(kv, T0);
    expect(kv.dump()[damagedKey(T0)]).toBe("{oops");
    expect(listDamaged(kv)).toEqual([damagedKey(T0)]);
    const doc = storedDoc(kv);
    expect(doc.projects.map((p) => p.id)).toEqual([INBOX_ID]);
    expect(doc.tasks).toEqual([]);
    expect(r).toMatchObject({ kind: "ok", raw: kv.dump()[KEYS.board], salvaged: 0 });
    expect(toDoc(r.board)).toEqual(doc);
  });

  test.each([
    ["null", "null"],
    ["a number", "42"],
    ["an array", "[]"],
    ["a string schemaVersion", JSON.stringify({ schemaVersion: "1", projects: [], tasks: [] })],
  ])("%s: the damaged path with a new board", (_, raw) => {
    const { kv } = store({ [KEYS.board]: raw });
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "ok", salvaged: 0 });
    expect(kv.dump()[damagedKey(T0)]).toBe(raw);
    expect(storedDoc(kv).tasks).toEqual([]);
  });

  test("one bad task: raw quarantined, the good task kept and stored", () => {
    const good = makeTask({ id: X, title: "Good" });
    const bad = { ...makeTask({ id: Y }), title: "" };
    const raw = docText([good, bad]);
    const { kv } = store({ [KEYS.board]: raw });
    const r = loadBoard(kv, T0 + DAY);
    expect(kv.dump()[damagedKey(T0 + DAY)]).toBe(raw);
    expect(r).toMatchObject({ kind: "ok", raw: kv.dump()[KEYS.board], salvaged: 1 });
    expect([...r.board.tasks.values()]).toEqual([good]);
    expect(storedDoc(kv).tasks).toEqual([good]);
  });

  test("salvage that drops Inbox stores Inbox too, equal to the board returned", () => {
    const raw = docText([makeTask({ id: X })], SCHEMA_VERSION, [{ ...INBOX, name: "" }]);
    const { kv } = store({ [KEYS.board]: raw });
    const r = loadBoard(kv, T0 + DAY);
    expect(r).toMatchObject({ kind: "ok", salvaged: 1 });
    expect(r.board.projects.has(INBOX_ID)).toBe(true);
    expect(storedDoc(kv)).toEqual(toDoc(r.board));
  });

  test("newer version: read-only with the text offered, storage untouched", () => {
    const raw = newerDocText();
    const seed = { [KEYS.board]: raw, [KEYS.prefs]: JSON.stringify(DEFAULT_PREFS) };
    const { kv } = store(seed);
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "readonly", reason: "newer", download: raw });
    expect([...r.board.projects.keys()]).toEqual([INBOX_ID]);
    expect(r.board.tasks.size).toBe(0);
    expect(kv.dump()).toEqual(seed);
  });

  test("a newer document with dated tasks is read-only, left byte-identical, and sets nothing aside", () => {
    const raw = newerDocText();
    const { kv } = store({ [KEYS.board]: raw });
    const r = loadBoard(kv, T0);
    expect(r).toEqual(
      expect.objectContaining({ kind: "readonly", reason: "newer", download: raw }),
    );
    expect(kv.dump()).toEqual({ [KEYS.board]: raw });
    expect(Object.keys(kv.dump()).filter((k) => k.startsWith(DAMAGED_PREFIX))).toEqual([]);
  });

  test("migrates a v1 board", () => {
    const v1 = JSON.stringify({
      schemaVersion: 1,
      projects: [INBOX],
      tasks: [makeTask({ id: X })],
    });
    const { kv } = store({ [KEYS.board]: v1 });
    const r = loaded(kv, T0 + DAY);
    expect(r.board.purged.size).toBe(0);
    expect([...r.board.tasks.keys()]).toEqual([X]);
    const text = kv.dump()[KEYS.board]!;
    expect(JSON.parse(text)).toMatchObject({ schemaVersion: SCHEMA_VERSION, purged: [] });
    expect(r.raw).toBe(text);
    expect(kv.get(backupKey(1))).toBe(v1);
  });

  test("a blocked v1 board is shown, migrated in memory", () => {
    const v1 = JSON.stringify({
      schemaVersion: 1,
      projects: [INBOX],
      tasks: [makeTask({ id: X })],
    });
    const { kv, failWith } = store({ [KEYS.board]: v1 });
    failWith(failOn("set", KEYS.probe, () => new Error("denied")));
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "readonly", reason: "blocked", download: null });
    expect([...r.board.tasks.keys()]).toEqual([X]);
  });

  describe("older version", () => {
    const raw = V0;

    test("migrated: backup holds the raw text, the migrated board is stored", () => {
      const { kv } = store({ [KEYS.board]: raw });
      const r = loadBoard(kv, T0 + DAY, toV1);
      expect(kv.dump()[backupKey(0)]).toBe(raw);
      const doc = storedDoc(kv);
      expect(doc.tasks.map((t) => t.id)).toEqual([X]);
      expect(r).toMatchObject({ kind: "ok", raw: kv.dump()[KEYS.board], salvaged: 0 });
      expect(toDoc(r.board)).toEqual(doc);
      expect(listDamaged(kv)).toEqual([]);
    });

    test("migrated doc with a bad task goes on to salvage", () => {
      const mixed = docText([makeTask({ id: X }), { ...makeTask({ id: Y }), title: "" }], 0);
      const { kv } = store({ [KEYS.board]: mixed });
      const r = loadBoard(kv, T0, toV1);
      expect(r).toMatchObject({ kind: "ok", salvaged: 1 });
      expect(kv.dump()[backupKey(0)]).toBe(mixed);
      expect(kv.dump()[damagedKey(T0)]).toBe(mixed);
      expect(storedDoc(kv).tasks.map((t) => t.id)).toEqual([X]);
    });

    test("no migration for the step: quarantined, and no backup is written", () => {
      const { kv } = store({ [KEYS.board]: raw });
      const r = loadBoard(kv, T0);
      expect(r).toMatchObject({ kind: "ok", salvaged: 0 });
      expect(kv.dump()[damagedKey(T0)]).toBe(raw);
      expect(kv.dump()[backupKey(0)]).toBeUndefined();
      expect(storedDoc(kv).tasks).toEqual([]);
    });

    test("a migration that throws: backup kept, raw quarantined, a new board stored", () => {
      const { kv } = store({ [KEYS.board]: raw });
      const boom = {
        0: () => {
          throw new Error("bug");
        },
        1: MIGRATIONS[1]!,
        2: MIGRATIONS[2]!,
      };
      const r = loadBoard(kv, T0, boom);
      expect(r).toMatchObject({ kind: "ok", salvaged: 0 });
      expect(kv.dump()[backupKey(0)]).toBe(raw);
      expect(kv.dump()[damagedKey(T0)]).toBe(raw);
      expect(storedDoc(kv).tasks).toEqual([]);
    });

    test("backup write fails: copy-failed, raw offered, storage unchanged", () => {
      const { kv, failWith } = store({ [KEYS.board]: raw });
      failWith(failOn("set", backupKey(0), quota));
      const r = loadBoard(kv, T0, toV1);
      expect(r).toMatchObject({ kind: "readonly", reason: "copy-failed", download: raw });
      expect(r.board.tasks.size).toBe(0);
      expect(kv.dump()).toEqual({ [KEYS.board]: raw });
    });

    test("writing the migrated board fails: copy-failed with the migrated board", () => {
      const { kv, failWith } = store({ [KEYS.board]: raw });
      failWith(failOn("set", KEYS.board, quota));
      const r = loadBoard(kv, T0, toV1);
      expect(r).toMatchObject({ kind: "readonly", reason: "copy-failed", download: raw });
      expect([...r.board.tasks.keys()]).toEqual([X]);
      expect(kv.dump()).toEqual({ [KEYS.board]: raw, [backupKey(0)]: raw });
    });
  });

  test.each([
    ["the damaged copy", damagedKey(T0)],
    ["the repaired board", KEYS.board],
  ])("writing %s fails: copy-failed with the salvaged board, stored text unchanged", (_, key) => {
    const raw = docText([makeTask({ id: X }), { ...makeTask({ id: Y }), title: "" }]);
    const { kv, failWith } = store({ [KEYS.board]: raw });
    failWith(failOn("set", key, quota));
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "readonly", reason: "copy-failed", download: raw });
    expect([...r.board.tasks.keys()]).toEqual([X]);
    expect(kv.dump()[KEYS.board]).toBe(raw);
  });

  test.each(["set", "remove"] as const)("probe %s throws: blocked, nothing written", (op) => {
    const raw = docText([makeTask({ id: X })]);
    const { kv, failWith } = store({ [KEYS.board]: raw });
    failWith(failOn(op, KEYS.probe, () => new DOMException("Access is denied.", "SecurityError")));
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "readonly", reason: "blocked", download: null });
    expect([...r.board.tasks.keys()]).toEqual([X]);
    expect(kv.dump()[KEYS.board]).toBe(raw);
    expect(listDamaged(kv)).toEqual([]);
  });

  test.each([
    ["missing", null, null],
    ["damaged", "{oops", "{oops"],
    ["older", V0, V0],
    ["newer", newerDocText(), newerDocText()],
  ])("blocked over %s text: download is the text the screen can't show", (_, raw, download) => {
    const { kv, failWith } = store(raw === null ? {} : { [KEYS.board]: raw });
    failWith(failOn("set", KEYS.probe, () => new Error("denied")));
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "readonly", reason: "blocked", download });
    expect(r.board.tasks.size).toBe(0);
    expect(kv.dump()).toEqual(raw === null ? {} : { [KEYS.board]: raw });
  });

  test("reading the board throws after the probe passed: blocked", () => {
    const { kv, failWith } = store({ [KEYS.board]: docText([]) });
    failWith(failOn("get", KEYS.board, () => new Error("denied")));
    expect(loadBoard(kv, T0)).toMatchObject({
      kind: "readonly",
      reason: "blocked",
      download: null,
    });
  });

  test("probe hits the quota: full, not blocked, so the board loads and commit says full", () => {
    const raw = docText([makeTask({ id: X })]);
    const { kv, failWith } = store({ [KEYS.board]: raw });
    failWith((op) => (op === "set" ? quota() : null));
    const r = loadBoard(kv, T0);
    expect(r).toMatchObject({ kind: "ok", raw, salvaged: 0 });
    expect([...r.board.tasks.keys()]).toEqual([X]);
    if (r.kind !== "ok") return;
    expect(commit(kv, r, add(Y, "y"), T0 + 1)).toEqual({ ok: false, reason: "full" });
    expect(kv.dump()).toEqual({ [KEYS.board]: raw });
  });
});

/** Another tab: on board read number N (1-based), `other(N)` may first replace the stored text. */
function racing(other: (n: number) => string | null) {
  const base = memoryKV();
  let reads = 0;
  const kv: KV & { dump(): Record<string, string>; reads(): number } = {
    ...base,
    get(k) {
      if (k === KEYS.board) {
        reads++;
        const text = other(reads);
        if (text !== null) base.set(KEYS.board, text);
      }
      return base.get(k);
    },
    reads: () => reads,
  };
  return { kv, base };
}

let rid = 0;
const freshTask = () =>
  makeTask({ id: `00000000-0000-4000-8000-${String(++rid).padStart(12, "0")}`, title: "other" });

describe("commit", () => {
  test("another tab writes between the read and the write: both changes survive and change runs again", () => {
    const { kv, base } = racing((n) => (n === 2 ? docText([makeTask({ id: Y })]) : null));
    base.set(KEYS.board, docText([]));
    const last = loaded(base);
    const change = vi.fn(add(X, "x"));
    const r = commit(kv, last, change, T0 + 1);
    expect(r.ok).toBe(true);
    expect(change).toHaveBeenCalledTimes(2);
    expect(
      storedDoc(base)
        .tasks.map((t) => t.id)
        .sort(),
    ).toEqual([X, Y]);
  });

  test("no concurrent write: change runs once and the board is read twice", () => {
    const { kv, base } = racing(() => null);
    base.set(KEYS.board, docText([]));
    const change = vi.fn(add(X, "x"));
    expect(commit(kv, loaded(base), change, T0 + 1).ok).toBe(true);
    expect(change).toHaveBeenCalledTimes(1);
    expect(kv.reads()).toBe(2);
  });

  test("another tab writes on every read: reload after three attempts, nothing of ours written", () => {
    let lastOther = "";
    const { kv, base } = racing((n) => (n >= 2 ? (lastOther = docText([freshTask()])) : null));
    base.set(KEYS.board, docText([]));
    const change = vi.fn(add(X, "x"));
    expect(commit(kv, loaded(base), change, T0 + 1)).toEqual({ ok: false, reason: "reload" });
    expect(change).toHaveBeenCalledTimes(3);
    expect(base.dump()[KEYS.board]).toBe(lastOther);
    expect(storedDoc(base).tasks.some((t) => t.id === X)).toBe(false);
  });

  test("the second read throwing is blocked, storage unchanged", () => {
    const raw = docText([]);
    const base = memoryKV();
    base.set(KEYS.board, raw);
    let reads = 0;
    const kv: KV = {
      ...base,
      get(k) {
        if (k === KEYS.board && ++reads === 2) throw new Error("denied");
        return base.get(k);
      },
    };
    expect(commit(kv, loaded(base), add(X, "x"), T0 + 1)).toEqual({ ok: false, reason: "blocked" });
    expect(base.dump()[KEYS.board]).toBe(raw);
  });

  test("change gets a fresh base on each attempt", () => {
    const { kv, base } = racing((n) => (n === 2 ? docText([freshTask()]) : null));
    base.set(KEYS.board, docText([]));
    const drafts: unknown[] = [];
    commit(kv, loaded(base), (d) => void drafts.push(d), T0 + 1);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).not.toBe(drafts[1]);
  });

  test("two tabs: a stale tab's commit lands on top of the other tab's write", () => {
    const { kv } = store({ [KEYS.board]: docText([]) });
    const a = loaded(kv);
    const b = loaded(kv);
    const aBefore = structuredClone(a.board);
    const rb = commit(kv, b, add(X, "x"), T0 + 1);
    expect(rb.ok).toBe(true);
    const ra = commit(kv, a, add(Y, "y"), T0 + 2);
    expect(storedDoc(kv).tasks.map((t) => t.id)).toEqual([X, Y]);
    expect(ra).toMatchObject({ ok: true, raw: kv.dump()[KEYS.board] });
    if (ra.ok) expect([...ra.board.tasks.keys()]).toEqual([X, Y]);
    expect(a.board).toEqual(aBefore);
  });

  test("first commit on a missing board stores Inbox and the change", () => {
    const { kv } = store();
    const r = commit(kv, loaded(kv), add(X, "x"), T0 + 1);
    expect(r).toMatchObject({ ok: true, raw: kv.dump()[KEYS.board] });
    const doc = storedDoc(kv);
    expect(doc.projects.map((p) => p.id)).toEqual([INBOX_ID]);
    expect(doc.tasks.map((t) => t.id)).toEqual([X]);
  });

  test("storage cleared elsewhere: the change lands on a new board", () => {
    const { kv } = store({ [KEYS.board]: docText([makeTask({ id: X })]) });
    const last = loaded(kv);
    kv.remove(KEYS.board);
    expect(commit(kv, last, add(Y, "y"), T0 + 1).ok).toBe(true);
    const doc = storedDoc(kv);
    expect(doc.projects.map((p) => p.id)).toEqual([INBOX_ID]);
    expect(doc.tasks.map((t) => t.id)).toEqual([Y]);
  });

  test.each(["QuotaExceededError", "NS_ERROR_DOM_QUOTA_REACHED"])(
    "set throws %s: full, storage and last.board unchanged",
    (name) => {
      const raw = docText([makeTask({ id: X })]);
      const { kv, failWith } = store({ [KEYS.board]: raw });
      const last = loaded(kv);
      const before = structuredClone(last.board);
      failWith(failOn("set", KEYS.board, () => new DOMException("full", name)));
      expect(commit(kv, last, add(Y, "y"), T0 + 1)).toEqual({ ok: false, reason: "full" });
      expect(kv.dump()).toEqual({ [KEYS.board]: raw });
      expect(last.board).toEqual(before);
    },
  );

  test.each([
    ["set throws a TypeError", failOn("set", KEYS.board, () => new TypeError("nope"))],
    ["get throws", failOn("get", KEYS.board, () => new Error("denied"))],
  ])("%s: blocked, storage unchanged", (_, fail) => {
    const raw = docText([]);
    const { kv, failWith } = store({ [KEYS.board]: raw });
    const last = loaded(kv);
    failWith(fail);
    expect(commit(kv, last, add(X, "x"), T0 + 1)).toEqual({ ok: false, reason: "blocked" });
    expect(kv.dump()).toEqual({ [KEYS.board]: raw });
  });

  test.each<[string, Change]>([
    ["empties a title", (b, now) => editTask(b, X, { title: "   " }, now)],
    [
      "throws",
      () => {
        throw new Error("bug");
      },
    ],
  ])("a change that %s: invalid, storage and last.board unchanged", (_, change) => {
    const raw = docText([makeTask({ id: X })]);
    const { kv } = store({ [KEYS.board]: raw });
    const last = loaded(kv);
    const before = structuredClone(last.board);
    expect(commit(kv, last, change, T0 + 1)).toEqual({ ok: false, reason: "invalid" });
    expect(kv.dump()).toEqual({ [KEYS.board]: raw });
    expect(last.board).toEqual(before);
  });

  test.each([
    ["a newer doc", newerDocText()],
    ["unparseable text", "{oops"],
    [
      "an invalid doc",
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, projects: [], tasks: [{}], purged: [] }),
    ],
  ])("storage replaced by %s: reload, nothing written", (_, text) => {
    const { kv } = store({ [KEYS.board]: docText([]) });
    const last = loaded(kv);
    kv.set(KEYS.board, text);
    expect(commit(kv, last, add(X, "x"), T0 + 1)).toEqual({ ok: false, reason: "reload" });
    expect(kv.dump()).toEqual({ [KEYS.board]: text });
  });
});

describe("prefs", () => {
  test("savePrefs writes only its patch, so an export keeps another tab's hideDone", () => {
    const { kv } = store();
    savePrefs(kv, { hideDone: true });
    const saved = savePrefs(kv, { lastExportAt: iso(T0) });
    expect(saved).toEqual({ ...DEFAULT_PREFS, hideDone: true, lastExportAt: iso(T0) });
    expect(loadPrefs(kv)).toEqual(saved);
  });

  test("unreadable prefs fall back to defaults, and storage errors never throw", () => {
    const { kv, failWith } = store({ [KEYS.prefs]: "{oops" });
    expect(loadPrefs(kv)).toEqual(DEFAULT_PREFS);
    failWith(() => new Error("denied"));
    expect(loadPrefs(kv)).toEqual(DEFAULT_PREFS);
    expect(savePrefs(kv, { hideDone: true })).toEqual({ ...DEFAULT_PREFS, hideDone: true });
  });
});
