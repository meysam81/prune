import { MSG } from "./messages";
import {
  INBOX_ID,
  LIMITS,
  MAX_TIMESTAMP_MS,
  iso,
  newInbox,
  type Board,
  type Priority,
  type Project,
  type Status,
  type Task,
  type Timestamp,
} from "./model";

export type TaskPatch = Partial<Pick<Task, "title" | "body" | "priority" | "projectId" | "due">>;

const ms = (t: Timestamp): number => Date.parse(t);

/**
 * Never goes backwards: a clock behind the record still moves it forward by 1 ms.
 * Capped at the schema's last valid instant; there the result equals `prev`, so it is not strictly later.
 */
export function stamp(prev: Timestamp | null, now: number): Timestamp {
  return iso(Math.min(MAX_TIMESTAMP_MS, prev === null ? now : Math.max(now, ms(prev) + 1)));
}

function liveTask(b: Board, id: string): Task | undefined {
  const t = b.tasks.get(id);
  return t && t.deletedAt === null ? t : undefined;
}

function liveProject(b: Board, id: string): Project | undefined {
  const p = b.projects.get(id);
  return p && p.deletedAt === null ? p : undefined;
}

function resolveProject(b: Board, id: string): string {
  return liveProject(b, id) ? id : INBOX_ID;
}

export function addTask(
  b: Board,
  t: { id: string; projectId: string; title: string; priority: Priority | null },
  now: number,
): void {
  const at = iso(now);
  b.tasks.set(t.id, {
    id: t.id,
    projectId: resolveProject(b, t.projectId),
    title: t.title.trim(),
    body: "",
    priority: t.priority,
    status: "todo",
    createdAt: at,
    updatedAt: at,
    startedAt: null,
    completedAt: null,
    deletedAt: null,
    due: null,
  });
}

export function editTask(b: Board, id: string, patch: TaskPatch, now: number): void {
  const t = liveTask(b, id);
  if (!t) return;
  if (patch.title !== undefined) t.title = patch.title.trim();
  if (patch.body !== undefined) t.body = patch.body;
  if (patch.priority !== undefined) t.priority = patch.priority;
  if (patch.due !== undefined) t.due = patch.due;
  t.projectId = resolveProject(b, patch.projectId ?? t.projectId);
  t.updatedAt = stamp(t.updatedAt, now);
}

export function moveTask(b: Board, id: string, to: Status, now: number): void {
  const t = liveTask(b, id);
  if (!t || t.status === to) return;
  const atLeastCreated = iso(Math.max(now, ms(t.createdAt)));
  if (to === "doing") t.startedAt ??= atLeastCreated;
  t.completedAt = to === "done" ? atLeastCreated : null;
  t.status = to;
  t.projectId = resolveProject(b, t.projectId);
  t.updatedAt = stamp(t.updatedAt, now);
}

export function deleteTask(b: Board, id: string, now: number): void {
  const t = liveTask(b, id);
  if (!t) return;
  t.updatedAt = stamp(t.updatedAt, now);
  t.deletedAt = t.updatedAt;
}

export function restoreTask(b: Board, id: string, now: number): void {
  const t = b.tasks.get(id);
  if (!t || t.deletedAt === null) return;
  t.deletedAt = null;
  t.projectId = resolveProject(b, t.projectId);
  t.updatedAt = stamp(t.updatedAt, now);
}

function assertNotInbox(id: string): void {
  if (id === INBOX_ID) throw new Error("Inbox cannot be renamed or deleted");
}

export function addProject(b: Board, p: { id: string; name: string }, now: number): void {
  const at = iso(now);
  b.projects.set(p.id, {
    id: p.id,
    name: p.name.trim(),
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
  });
}

export function renameProject(b: Board, id: string, name: string, now: number): void {
  assertNotInbox(id);
  const p = liveProject(b, id);
  if (!p) return;
  p.name = name.trim();
  p.updatedAt = stamp(p.updatedAt, now);
}

/** Returns the ids of the live tasks moved to Inbox. */
export function deleteProject(b: Board, id: string, now: number): string[] {
  assertNotInbox(id);
  const p = liveProject(b, id);
  if (!p) return [];
  const moved: string[] = [];
  for (const t of b.tasks.values()) {
    if (t.deletedAt !== null || t.projectId !== id) continue;
    t.projectId = INBOX_ID;
    t.updatedAt = stamp(t.updatedAt, now);
    moved.push(t.id);
  }
  p.updatedAt = stamp(p.updatedAt, now);
  p.deletedAt = p.updatedAt;
  return moved;
}

export function restoreProject(b: Board, id: string, moved: string[], now: number): void {
  const p = b.projects.get(id);
  if (!p || p.deletedAt === null || id === INBOX_ID) return;
  p.name = uniqueName(b, p.name, id);
  p.deletedAt = null;
  p.updatedAt = stamp(p.updatedAt, now);
  for (const tid of moved) {
    const t = liveTask(b, tid);
    if (!t || t.projectId !== INBOX_ID) continue;
    t.projectId = id;
    t.updatedAt = stamp(t.updatedAt, now);
  }
}

export function deletedCounts(b: Board): { tasks: number; projects: number } {
  let tasks = 0;
  let projects = 0;
  for (const t of b.tasks.values()) if (t.deletedAt !== null) tasks++;
  for (const p of b.projects.values()) if (p.deletedAt !== null && p.id !== INBOX_ID) projects++;
  return { tasks, projects };
}

/** Removes deleted records for good and records each id in `b.purged` at the record's own `updatedAt`. */
export function purgeDeleted(b: Board): { tasks: number; projects: number } {
  const counts = deletedCounts(b);
  for (const [id, t] of b.tasks) {
    if (t.deletedAt === null) continue;
    b.purged.set(id, t.updatedAt);
    b.tasks.delete(id);
  }
  for (const [id, p] of b.projects) {
    if (p.deletedAt === null || id === INBOX_ID) continue;
    b.purged.set(id, p.updatedAt);
    b.projects.delete(id);
  }
  return counts;
}

function nameTaken(b: Board, name: string, exceptId?: string): boolean {
  const key = name.trim().toLowerCase();
  for (const p of b.projects.values()) {
    if (p.deletedAt === null && p.id !== exceptId && p.name.toLowerCase() === key) return true;
  }
  return false;
}

/** The input check the UI runs before `addProject` / `renameProject`. */
export function projectNameError(b: Board, name: string, exceptId?: string): string | null {
  const n = name.trim();
  if (n === "") return MSG.nameEmpty;
  if (n.length > LIMITS.projectName) return MSG.nameTooLong;
  return nameTaken(b, n, exceptId) ? MSG.nameTaken : null;
}

/** `name`, or `name (2)`, `name (3)`, ... when taken by a live project. */
export function uniqueName(b: Board, name: string, exceptId?: string): string {
  const base = name.trim();
  if (!nameTaken(b, base, exceptId)) return base;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = base.slice(0, LIMITS.projectName - suffix.length) + suffix;
    if (!nameTaken(b, candidate, exceptId)) return candidate;
  }
}

export function ensureInbox(b: Board, now: number): void {
  const inbox = b.projects.get(INBOX_ID);
  if (!inbox) {
    b.projects.set(INBOX_ID, newInbox());
  } else if (inbox.deletedAt !== null) {
    // A deleted Inbox record is shown live; reviving it is a local write.
    inbox.deletedAt = null;
    inbox.updatedAt = stamp(inbox.updatedAt, now);
  }
}
