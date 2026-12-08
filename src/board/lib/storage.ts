import { KEYS, backupKey, damagedKey, type KV } from "./kv";
import {
  DEFAULT_PREFS,
  SCHEMA_VERSION,
  newBoard,
  toBoard,
  toDoc,
  type Board,
  type Prefs,
} from "./model";
import { MIGRATIONS, migrateDoc, type Migration } from "./migrations";
import { ensureInbox } from "./ops";
import { boardDocSchema, parseBoardDoc, parsePrefs, salvageBoardDoc } from "./schema";

export type Change = (draft: Board, now: number) => void;
export type ReadonlyReason = "blocked" | "newer" | "copy-failed";
export type LoadResult =
  | { kind: "ok"; board: Board; raw: string | null; salvaged: number }
  | { kind: "readonly"; reason: ReadonlyReason; board: Board; download: string | null };
export type CommitResult =
  | { ok: true; board: Board; raw: string }
  | { ok: false; reason: "full" | "blocked" | "invalid" | "reload" };

export { MIGRATIONS, type Migration };

function isQuota(e: unknown): boolean {
  return (
    e instanceof DOMException &&
    (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

const serialize = (b: Board): string => JSON.stringify(toDoc(b));

const copyFailed = (board: Board, raw: string): LoadResult => ({
  kind: "readonly",
  reason: "copy-failed",
  board,
  download: raw,
});

/** An older doc brought to the current version in memory; anything else as it is. */
function upgraded(v: unknown): unknown {
  const old =
    typeof v === "object" && v !== null ? (v as Record<string, unknown>).schemaVersion : 0;
  if (typeof old !== "number" || old >= SCHEMA_VERSION) return v;
  try {
    return migrateDoc(v, old);
  } catch {
    return v;
  }
}

/** Storage refuses writes: show what parses; offer the text when the screen can't show it. */
function blocked(kv: KV): LoadResult {
  let raw: string | null = null;
  try {
    raw = kv.get(KEYS.board);
  } catch {
    // best effort: nothing readable
  }
  const doc = raw === null ? null : parseBoardDoc(upgraded(parseJson(raw)));
  return {
    kind: "readonly",
    reason: "blocked",
    board: doc ? toBoard(doc) : newBoard(),
    download: doc ? null : raw,
  };
}

/** Quarantines `raw`, then stores `board` in its place. */
function damaged(kv: KV, raw: string, board: Board, salvaged: number, now: number): LoadResult {
  const out = serialize(board);
  try {
    kv.set(damagedKey(now), raw);
    kv.set(KEYS.board, out);
  } catch {
    return copyFailed(board, raw);
  }
  return { kind: "ok", board, raw: out, salvaged };
}

export function loadBoard(
  kv: KV,
  now: number,
  migrations: Record<number, Migration> = MIGRATIONS,
): LoadResult {
  // 1. Probe. A quota error means full, not blocked: the first commit reports it.
  try {
    kv.set(KEYS.probe, "1");
    kv.remove(KEYS.probe);
  } catch (e) {
    if (!isQuota(e)) return blocked(kv);
  }

  // 2. Missing: a new board, first written by the first commit.
  let raw: string | null;
  try {
    raw = kv.get(KEYS.board);
  } catch {
    return blocked(kv);
  }
  if (raw === null) return { kind: "ok", board: newBoard(), raw: null, salvaged: 0 };

  // 3. Not an object with a numeric schemaVersion.
  const value = parseJson(raw);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return damaged(kv, raw, newBoard(), 0, now);
  }
  const old: unknown = (value as Record<string, unknown>).schemaVersion;
  if (typeof old !== "number") return damaged(kv, raw, newBoard(), 0, now);

  // 4. Newer: read-only, nothing written.
  if (old > SCHEMA_VERSION) {
    return { kind: "readonly", reason: "newer", board: newBoard(), download: raw };
  }

  // 5. Older: every step must exist before the backup is written.
  let doc: unknown = value;
  const migrating = old < SCHEMA_VERSION;
  if (migrating) {
    const steps: Migration[] = [];
    for (let v = old; v < SCHEMA_VERSION; v++) {
      const step = migrations[v];
      if (!step) return damaged(kv, raw, newBoard(), 0, now);
      steps.push(step);
    }
    try {
      kv.set(backupKey(old), raw);
    } catch {
      return copyFailed(newBoard(), raw);
    }
    try {
      doc = steps.reduce((d, step) => step(d), doc);
    } catch {
      return damaged(kv, raw, newBoard(), 0, now);
    }
  }

  // 6. Valid: an unmigrated doc is kept as stored; a migrated one is written.
  const parsed = parseBoardDoc(doc);
  if (parsed) {
    const board = toBoard(parsed);
    ensureInbox(board, now);
    if (!migrating) return { kind: "ok", board, raw, salvaged: 0 };
    const out = serialize(board);
    try {
      kv.set(KEYS.board, out);
    } catch {
      return copyFailed(board, raw);
    }
    return { kind: "ok", board, raw: out, salvaged: 0 };
  }

  // 7. Keep every record that passes; quarantine the original text.
  const salvage = salvageBoardDoc(doc);
  if (!salvage) return damaged(kv, raw, newBoard(), 0, now);
  const board = toBoard(salvage.doc);
  ensureInbox(board, now);
  return damaged(kv, raw, board, salvage.dropped, now);
}

/** Attempts in total, the first included. */
const COMMIT_ATTEMPTS = 3;

export function commit(
  kv: KV,
  last: { board: Board; raw: string | null },
  change: Change,
  now: number,
): CommitResult {
  let stored: string | null;
  try {
    stored = kv.get(KEYS.board);
  } catch {
    return { ok: false, reason: "blocked" };
  }
  for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt++) {
    // 1-2. Apply the change to what storage holds now, never to a stale copy.
    let base: Board;
    if (stored === last.raw) {
      // ponytail: clones the whole board per change; fine up to tens of thousands of tasks
      base = structuredClone(last.board);
    } else if (stored === null) {
      base = newBoard();
    } else {
      const doc = parseBoardDoc(parseJson(stored));
      if (!doc) return { ok: false, reason: "reload" };
      base = toBoard(doc);
    }
    ensureInbox(base, now);

    // 3. Apply, then validate.
    try {
      change(base, now);
    } catch {
      return { ok: false, reason: "invalid" };
    }
    const doc = toDoc(base);
    if (!boardDocSchema.safeParse(doc).success) return { ok: false, reason: "invalid" };

    // 4. Re-read right before writing; another tab that wrote meanwhile gets this change redone on top.
    // localStorage has no compare-and-set, so this shrinks the window but does not close it.
    const raw = JSON.stringify(doc);
    let again: string | null;
    try {
      again = kv.get(KEYS.board);
    } catch {
      return { ok: false, reason: "blocked" };
    }
    if (again !== stored) {
      stored = again;
      continue;
    }
    try {
      kv.set(KEYS.board, raw);
    } catch (e) {
      return { ok: false, reason: isQuota(e) ? "full" : "blocked" };
    }
    return { ok: true, board: base, raw };
  }
  return { ok: false, reason: "reload" };
}

export function loadPrefs(kv: KV): Prefs {
  try {
    const raw = kv.get(KEYS.prefs);
    return parsePrefs(raw === null ? null : JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Writes only `patch` over the stored prefs, so one tab never resets another tab's fields. */
export function savePrefs(kv: KV, patch: Partial<Prefs>): Prefs {
  const next = { ...loadPrefs(kv), ...patch };
  try {
    kv.set(KEYS.prefs, JSON.stringify(next));
  } catch {
    // ponytail: prefs are cosmetic, so a failed write is dropped; the board's commit reports storage trouble
  }
  return next;
}
