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
  /** A local calendar date, `YYYY-MM-DD`, year 0001 to 9999: no time, no zone. */
  due: string | null;
}

export interface Project {
  id: string;
  name: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  deletedAt: Timestamp | null;
}

/** A record removed for good: `at` is the purged record's own `updatedAt`, so a later write on any device survives it. */
export interface PurgeEntry {
  id: string;
  at: Timestamp;
}

export interface BoardDoc {
  schemaVersion: 3;
  projects: Project[];
  tasks: Task[];
  purged: PurgeEntry[];
}

/** Device-local, never exported or synced. */
export interface Prefs {
  view: "all" | string;
  hideDone: boolean;
  lastExportAt: Timestamp | null;
  persisted: boolean | null;
  /** Desktop reminders opted into on this device (the in-page reminder needs no opt-in). */
  remind: boolean;
  /** The local date the reminder last showed on this device. */
  remindedOn: string | null;
}

export interface Board {
  projects: Map<string, Project>;
  tasks: Map<string, Task>;
  purged: Map<string, Timestamp>;
}

export const INBOX_ID = "inbox";

/** Whether the board holds anything the user made: a task or a project (deleted ones too) or a purge record. The Inbox alone is not. */
export function hasUserRecords(doc: BoardDoc): boolean {
  return (
    doc.tasks.length > 0 || doc.purged.length > 0 || doc.projects.some((p) => p.id !== INBOX_ID)
  );
}
export const SCHEMA_VERSION = 3;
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
  remind: false,
  remindedOn: null,
};

export function iso(ms: number): Timestamp {
  return new Date(ms).toISOString();
}

export function toBoard(doc: BoardDoc): Board {
  return {
    projects: new Map(doc.projects.map((p) => [p.id, p])),
    tasks: new Map(doc.tasks.map((t) => [t.id, t])),
    purged: new Map(doc.purged.map((e) => [e.id, e.at])),
  };
}

/** Deterministic: records keep Map insertion order. */
export function toDoc(b: Board): BoardDoc {
  return {
    schemaVersion: SCHEMA_VERSION,
    projects: [...b.projects.values()],
    tasks: [...b.tasks.values()],
    purged: [...b.purged].map(([id, at]) => ({ id, at })),
  };
}

/** The timestamp of a board nobody has written yet: every device's new Inbox carries it, so any real write beats it. */
export const EPOCH: Timestamp = "1970-01-01T00:00:00.000Z";

/** `9999-12-31T23:59:59.999Z`, the last instant the schema accepts. */
export const MAX_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export function newInbox(): Project {
  return { id: INBOX_ID, name: "Inbox", createdAt: EPOCH, updatedAt: EPOCH, deletedAt: null };
}

export function newBoard(): Board {
  return { projects: new Map([[INBOX_ID, newInbox()]]), tasks: new Map(), purged: new Map() };
}
