import { canonical, incomingWins, merge, undoMerge, type MergeResult } from "./merge";
import {
  INBOX_ID,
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

/** M1's `nameTaken` rule: names match case-insensitively. */
const nameKey = (p: Project): string => p.name.trim().toLowerCase();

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

/** Step 1: one copy per id, the later `updatedAt` (ties: greater canonical JSON), whichever side holds it. */
function lastWriteWins<T extends Rec>(local: T[], remote: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of [...local, ...remote]) if (incomingWins(out.get(r.id), r)) out.set(r.id, r);
  return out;
}

/** Step 2: a record survives its purge entry only when written after it; then the entry goes. */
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

/** The earliest timestamp either document holds, or the epoch when both hold none. */
function earliest(docs: BoardDoc[]): number {
  let min = Infinity;
  for (const d of docs) {
    for (const t of d.tasks) {
      for (const s of [t.createdAt, t.updatedAt, t.startedAt, t.completedAt, t.deletedAt]) {
        if (s !== null) min = Math.min(min, ms(s));
      }
    }
    for (const p of d.projects) {
      for (const s of [p.createdAt, p.updatedAt, p.deletedAt])
        if (s !== null) min = Math.min(min, ms(s));
    }
    for (const e of d.purged) min = Math.min(min, ms(e.at));
  }
  return min === Infinity ? 0 : min;
}

/** A live Inbox, repaired from the documents' own timestamps, never the clock. */
function repairInbox(projects: Map<string, Project>, docs: BoardDoc[]): void {
  const inbox = projects.get(INBOX_ID);
  if (!inbox) {
    const at = iso(earliest(docs));
    projects.set(INBOX_ID, {
      id: INBOX_ID,
      name: "Inbox",
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
    });
  } else if (inbox.deletedAt !== null) {
    // Equals `deletedAt + 1 ms` for every record ops write (they set both to one value);
    // the max keeps `updatedAt` moving forward on any other input.
    const at = iso(Math.max(ms(inbox.updatedAt), ms(inbox.deletedAt)) + 1);
    projects.set(INBOX_ID, { ...inbox, updatedAt: at, deletedAt: null });
  }
}

/** Earliest `createdAt`, then the smaller id. */
const older = (p: Project, q: Project): boolean =>
  ms(p.createdAt) !== ms(q.createdAt) ? ms(p.createdAt) < ms(q.createdAt) : p.id < q.id;

/** Step 3: live projects of one name fold into the oldest; their live tasks move to it. */
function fold(projects: Map<string, Project>, tasks: Map<string, Task>): void {
  const groups = new Map<string, Project[]>();
  for (const p of projects.values()) {
    if (p.deletedAt !== null || p.id === INBOX_ID) continue;
    const g = groups.get(nameKey(p));
    if (g) g.push(p);
    else groups.set(nameKey(p), [p]);
  }
  const into = new Map<string, { loser: Project; keeper: Project }>();
  for (const g of groups.values()) {
    const keeper = g.reduce((k, p) => (older(p, k) ? p : k));
    for (const loser of g) {
      if (loser === keeper) continue;
      const at = iso(Math.max(ms(loser.updatedAt), ms(keeper.updatedAt)) + 1);
      projects.set(loser.id, { ...loser, updatedAt: at, deletedAt: at });
      into.set(loser.id, { loser, keeper });
    }
  }
  for (const t of tasks.values()) {
    const f = t.deletedAt === null ? into.get(t.projectId) : undefined;
    if (!f) continue;
    const at = Math.max(ms(t.updatedAt), ms(f.loser.updatedAt), ms(f.keeper.updatedAt)) + 1;
    tasks.set(t.id, { ...t, projectId: f.keeper.id, updatedAt: iso(at) });
  }
}

/** Step 4: a live task whose project is deleted or missing moves to the live namesake, else Inbox. */
function rehomeOrphans(projects: Map<string, Project>, tasks: Map<string, Task>): void {
  // After the fold, live names are unique (the Inbox aside).
  const live = new Map<string, string>();
  for (const p of projects.values()) {
    if (p.deletedAt === null && p.id !== INBOX_ID) live.set(nameKey(p), p.id);
  }
  for (const t of tasks.values()) {
    if (t.deletedAt !== null) continue;
    const p = projects.get(t.projectId);
    if (p?.deletedAt === null) continue;
    const to = (p && live.get(nameKey(p))) ?? INBOX_ID;
    const at = Math.max(ms(t.updatedAt), p ? ms(p.updatedAt) : -Infinity) + 1;
    tasks.set(t.id, { ...t, projectId: to, updatedAt: iso(at) });
  }
}

/**
 * The sync merge (spec 8.2 steps 1-4). Pure and clock-free: every timestamp it
 * writes comes from the records involved, so devices holding the same records
 * produce the same document, in either argument order.
 */
export function mergeSync(local: BoardDoc, remote: BoardDoc): BoardDoc {
  const projects = lastWriteWins(local.projects, remote.projects);
  const tasks = lastWriteWins(local.tasks, remote.tasks);
  const purged = applyPurges(local.purged, remote.purged, [tasks, projects]);
  repairInbox(projects, [local, remote]);
  fold(projects, tasks);
  rehomeOrphans(projects, tasks);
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
