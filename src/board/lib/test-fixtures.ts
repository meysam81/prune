// Test-only helpers: never import from app code.
import { INBOX_ID, iso, type Board, type Project, type Task } from "./model";

export const T0 = Date.parse("2026-12-01T09:00:00.000Z");
export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

export function makeTask(p: Partial<Task> = {}): Task {
  return {
    id: crypto.randomUUID(),
    projectId: INBOX_ID,
    title: "Task",
    body: "",
    priority: null,
    status: "todo",
    createdAt: iso(T0),
    updatedAt: iso(T0),
    startedAt: null,
    completedAt: null,
    deletedAt: null,
    ...p,
  };
}

export function makeProject(p: Partial<Project> = {}): Project {
  return {
    id: crypto.randomUUID(),
    name: "Project",
    createdAt: iso(T0),
    updatedAt: iso(T0),
    deletedAt: null,
    ...p,
  };
}

export function boardOf(tasks: Task[], projects: Project[] = []): Board {
  const inbox = makeProject({ id: INBOX_ID, name: "Inbox" });
  const all = projects.some((x) => x.id === INBOX_ID) ? projects : [inbox, ...projects];
  return {
    projects: new Map(all.map((x) => [x.id, x])),
    tasks: new Map(tasks.map((x) => [x.id, x])),
  };
}
