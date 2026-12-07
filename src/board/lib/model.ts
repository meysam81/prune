export type Priority = 0 | 1 | 2 | 3 | 4 | 5;
export type Status = "todo" | "doing" | "done";
/** Exactly `Date.prototype.toISOString()`: YYYY-MM-DDTHH:mm:ss.sssZ */
export type Timestamp = string;

export interface Task {
  id: string;
  projectId: string;
  title: string;
  body: string;
  priority: Priority | null;
  status: Status;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  startedAt: Timestamp | null;
  completedAt: Timestamp | null;
  deletedAt: Timestamp | null;
}

export interface Project {
  id: string;
  name: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  deletedAt: Timestamp | null;
}

export interface BoardDoc {
  schemaVersion: 1;
  projects: Project[];
  tasks: Task[];
}

/** Device-local, never exported or synced. */
export interface Prefs {
  view: "all" | string;
  hideDone: boolean;
  lastExportAt: Timestamp | null;
  persisted: boolean | null;
}

export interface Board {
  projects: Map<string, Project>;
  tasks: Map<string, Task>;
}

export const INBOX_ID = "inbox";
export const SCHEMA_VERSION = 1;
export const STATUSES = ["todo", "doing", "done"] as const;

export const LIMITS = {
  title: 200,
  body: 10_000,
  projectName: 60,
  importBytes: 32 * 1024 * 1024,
} as const;

export const DEFAULT_PREFS: Prefs = {
  view: "all",
  hideDone: false,
  lastExportAt: null,
  persisted: null,
};

export function iso(ms: number): Timestamp {
  return new Date(ms).toISOString();
}

export function toBoard(doc: BoardDoc): Board {
  return {
    projects: new Map(doc.projects.map((p) => [p.id, p])),
    tasks: new Map(doc.tasks.map((t) => [t.id, t])),
  };
}

/** Deterministic: records keep Map insertion order. */
export function toDoc(b: Board): BoardDoc {
  return {
    schemaVersion: SCHEMA_VERSION,
    projects: [...b.projects.values()],
    tasks: [...b.tasks.values()],
  };
}

export function newBoard(now: number): Board {
  const t = iso(now);
  const inbox: Project = {
    id: INBOX_ID,
    name: "Inbox",
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  return { projects: new Map([[INBOX_ID, inbox]]), tasks: new Map() };
}
