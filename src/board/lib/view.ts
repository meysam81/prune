import { INBOX_ID, type Board, type Project, type Status, type Task } from "./model";

const byId = (a: Task, b: Task) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function compareOpen(a: Task, b: Task): number {
  const pa = a.priority ?? 6;
  const pb = b.priority ?? 6;
  if (pa !== pb) return pa - pb;
  const ca = Date.parse(a.createdAt);
  const cb = Date.parse(b.createdAt);
  return ca !== cb ? ca - cb : byId(a, b);
}

export function compareDone(a: Task, b: Task): number {
  const ca = a.completedAt === null ? 0 : Date.parse(a.completedAt);
  const cb = b.completedAt === null ? 0 : Date.parse(b.completedAt);
  return ca !== cb ? cb - ca : byId(a, b);
}

export function effectiveProjectId(b: Board, t: Task): string {
  const p = b.projects.get(t.projectId);
  return p && p.deletedAt === null ? p.id : INBOX_ID;
}

function inView(b: Board, t: Task, view: string): boolean {
  return view === "all" || effectiveProjectId(b, t) === view;
}

export function tasksInView(b: Board, view: string): Task[] {
  return [...b.tasks.values()].filter((t) => t.deletedAt === null && inView(b, t, view));
}

export function columnTasks(b: Board, view: string, status: Status): Task[] {
  return tasksInView(b, view)
    .filter((t) => t.status === status)
    .sort(status === "done" ? compareDone : compareOpen);
}

export function liveProjects(b: Board): Project[] {
  return [...b.projects.values()]
    .filter((p) => p.deletedAt === null && p.id !== INBOX_ID)
    .sort(
      (x, y) =>
        x.name.localeCompare(y.name, undefined, { sensitivity: "base" }) ||
        (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
}

/** Deleted tasks included: completion history survives deletion (spec 7). */
export function completedInView(b: Board, view: string): Task[] {
  return [...b.tasks.values()].filter((t) => t.completedAt !== null && inView(b, t, view));
}
