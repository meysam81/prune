import { INBOX_ID, type Board, type BoardDoc, type Project, type Task } from "./model";
import { uniqueName } from "./ops";

export interface UndoRecord {
  kind: "task" | "project";
  id: string;
  before: Task | Project | null;
  after: Task | Project;
}

export interface MergeResult {
  added: number;
  updated: number;
  undo: UndoRecord[];
}

type Rec = Task | Project;

/**
 * JSON with sorted keys: equal records give equal strings whatever their key order.
 * The key list also filters nested objects, so this holds only while records are flat.
 */
export function canonical(r: Rec): string {
  return JSON.stringify(r, Object.keys(r).sort());
}

/**
 * Decided on the file's record as written: absent locally, or the later
 * `updatedAt`, or on a tie the greater canonical JSON, so every device agrees.
 */
export function incomingWins(local: Rec | undefined, incoming: Rec): boolean {
  if (!local) return true;
  const a = Date.parse(incoming.updatedAt);
  const b = Date.parse(local.updatedAt);
  return a !== b ? a > b : canonical(incoming) > canonical(local);
}

/**
 * Writes `after` unless it equals the local record, and records the undo entry.
 * The undo list gets its own copy, so it never shares an object with the board.
 */
function write<T extends Rec>(
  out: MergeResult,
  map: Map<string, T>,
  kind: UndoRecord["kind"],
  after: T,
): void {
  const before = map.get(after.id) ?? null;
  if (before && canonical(after) === canonical(before)) return;
  map.set(after.id, after);
  if (before) out.updated++;
  else out.added++;
  out.undo.push({ kind, id: after.id, before, after: { ...after } });
}

/** Spec 5.5 steps 2-3, applied to `draft`: projects first, then tasks. */
export function merge(draft: Board, incoming: BoardDoc): MergeResult {
  const out: MergeResult = { added: 0, updated: 0, undo: [] };

  // Pass 1: every project's winner. The local Inbox is always kept.
  const won = incoming.projects.filter(
    (p) => p.id !== INBOX_ID && incomingWins(draft.projects.get(p.id), p),
  );

  // Pass 2: rename live winners against the final names: local projects that
  // stay, then earlier winners, so of two imported projects the later one is
  // renamed. A separate map keeps the draft's record order untouched.
  const pending = new Set(won.map((p) => p.id));
  const names: Board = {
    projects: new Map([...draft.projects].filter(([id]) => !pending.has(id))),
    tasks: draft.tasks,
    purged: draft.purged,
  };
  for (const p of won) {
    const after = { ...p };
    if (after.deletedAt === null) after.name = uniqueName(names, after.name, after.id);
    names.projects.set(after.id, after);
    write(out, draft.projects, "project", after);
  }

  for (const t of incoming.tasks) {
    if (incomingWins(draft.tasks.get(t.id), t)) write(out, draft.tasks, "task", { ...t });
  }
  return out;
}

/** Reverts only records still exactly as the import left them (spec 19). */
export function undoMerge(draft: Board, undo: UndoRecord[]): void {
  for (const u of undo) {
    // `kind` pairs each record with its own map.
    const map: Map<string, Rec> = u.kind === "task" ? draft.tasks : draft.projects;
    const current = map.get(u.id);
    if (!current || canonical(current) !== canonical(u.after)) continue;
    if (u.before === null) map.delete(u.id);
    else map.set(u.id, { ...u.before });
  }
}
