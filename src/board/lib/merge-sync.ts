import { canonical, incomingWins, merge, undoMerge, type MergeResult } from "./merge";
import {
  SCHEMA_VERSION,
  iso,
  toBoard,
  toDoc,
  type Board,
  type BoardDoc,
  type Project,
  type PurgeEntry,
  type Task,
  type Timestamp,
} from "./model";
import { stamp } from "./ops";

type Rec = Task | Project;

const ms = (t: Timestamp): number => Date.parse(t);

/** Plain code-unit order: the same on every device, unlike `localeCompare`. */
const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * The document as one string: records and purge entries sorted by id, keys by name,
 * so equal content gives equal text whatever the Map order (spec 8.3).
 */
export function canonicalDoc(doc: BoardDoc): string {
  const rows = (rs: Rec[]) => [...rs].sort(byId).map(canonical).join(",");
  const purged = [...doc.purged]
    .sort(byId)
    .map((e) => JSON.stringify({ at: e.at, id: e.id }))
    .join(",");
  return `{"projects":[${rows(doc.projects)}],"purged":[${purged}],"schemaVersion":${doc.schemaVersion},"tasks":[${rows(doc.tasks)}]}`;
}

/** One copy per id, the later `updatedAt` (ties: greater canonical JSON), whichever side holds it. */
function lastWriteWins<T extends Rec>(local: T[], remote: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of [...local, ...remote]) if (incomingWins(out.get(r.id), r)) out.set(r.id, r);
  return out;
}

/** A record survives its purge entry only when written after it; then the entry goes. */
function applyPurges(
  local: PurgeEntry[],
  remote: PurgeEntry[],
  maps: Map<string, Rec>[],
): Map<string, Timestamp> {
  // ponytail: the purged list grows without bound, about 60 bytes per purged record.
  const purged = new Map<string, Timestamp>();
  for (const e of [...local, ...remote]) {
    const prev = purged.get(e.id);
    if (prev === undefined || ms(e.at) > ms(prev)) purged.set(e.id, e.at);
  }
  for (const [id, at] of purged) {
    let survives = false;
    for (const map of maps) {
      const r = map.get(id);
      if (!r) continue;
      if (ms(r.updatedAt) > ms(at)) survives = true;
      else map.delete(id);
    }
    if (survives) purged.delete(id);
  }
  return purged;
}

/**
 * The sync merge (spec 8.6): per record last write wins, then the purge rule. It
 * writes no timestamp and creates no record, so it is commutative, associative
 * and idempotent: devices holding the same records converge on the same document.
 */
export function mergeSync(local: BoardDoc, remote: BoardDoc): BoardDoc {
  const projects = lastWriteWins(local.projects, remote.projects);
  const tasks = lastWriteWins(local.tasks, remote.tasks);
  const purged = applyPurges(local.purged, remote.purged, [tasks, projects]);
  // Copies: the result shares no object with either input.
  return {
    schemaVersion: SCHEMA_VERSION,
    projects: [...projects.values()].sort(byId).map((p) => ({ ...p })),
    tasks: [...tasks.values()].sort(byId).map((t) => ({ ...t })),
    purged: [...purged].map(([id, at]) => ({ id, at })).sort(byId),
  };
}

/** Ids the map holds keep their place; ids it lacks go last; ids `next` lacks go. */
function replaceEntries<V>(map: Map<string, V>, next: Map<string, V>): void {
  for (const id of map.keys()) if (!next.has(id)) map.delete(id);
  for (const [id, v] of next) map.set(id, v);
}

/**
 * `mergeSync` applied to `draft` in place, for use inside `commit()`. Returns
 * whether the canonical document changed; when it did not, `draft` is untouched.
 */
export function mergeSyncInto(draft: Board, remote: BoardDoc): boolean {
  const local = toDoc(draft);
  const next = mergeSync(local, remote);
  if (canonicalDoc(next) === canonicalDoc(local)) return false;
  const b = toBoard(next);
  replaceEntries(draft.projects, b.projects);
  replaceEntries(draft.tasks, b.tasks);
  replaceEntries(draft.purged, b.purged);
  return true;
}

/** M1's merge result, plus the purge entries the import dropped, so Undo can put them back. */
export interface ImportMerge extends MergeResult {
  unpurged: PurgeEntry[];
}

/**
 * M1's `merge()`, after one step: an incoming record whose id this board purged
 * comes back later than its purge entry, which is dropped (spec 8.2 step 2).
 */
export function mergeImport(draft: Board, incoming: BoardDoc, now: number): ImportMerge {
  const back = <T extends Rec>(r: T): T => {
    const at = draft.purged.get(r.id);
    if (at === undefined) return r;
    return { ...r, updatedAt: stamp(iso(Math.max(ms(r.updatedAt), ms(at))), now) };
  };
  const doc: BoardDoc = {
    ...incoming,
    projects: incoming.projects.map(back),
    tasks: incoming.tasks.map(back),
  };
  const unpurged: PurgeEntry[] = [];
  for (const r of [...doc.projects, ...doc.tasks]) {
    const at = draft.purged.get(r.id);
    if (at === undefined) continue;
    unpurged.push({ id: r.id, at });
    draft.purged.delete(r.id);
  }
  return { ...merge(draft, doc), unpurged };
}

/**
 * Reverts this device to its state before the import, for every record still as
 * the import left it (M1's `undoMerge`): an added record goes, an overwritten one
 * is back with its own timestamps, and a purge entry the import dropped returns.
 * A record edited since is left alone. It writes no tombstone and no new purge
 * entry, so it is safe only because the sync engine holds pushes, in every tab,
 * while an import's Undo toast is open: an undone import never reaches the server
 * or another device.
 */
export function undoImport(draft: Board, r: ImportMerge): void {
  undoMerge(draft, r.undo);
  for (const e of r.unpurged) {
    if (!draft.tasks.has(e.id) && !draft.projects.has(e.id)) draft.purged.set(e.id, e.at);
  }
}
