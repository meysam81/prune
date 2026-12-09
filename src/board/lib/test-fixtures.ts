// Test-only helpers: never import from app code.
import type { KV } from "./kv";
import { INBOX_ID, SCHEMA_VERSION, iso, type Board, type Project, type Task } from "./model";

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
    due: null,
    ...p,
  };
}

/**
 * The text of a board saved by the next schema version: a real v3-shaped document
 * (dated task, purge list) so it stays well formed whatever the next version adds.
 */
export function newerDocText(marker = "newer"): string {
  const task = {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    projectId: INBOX_ID,
    title: "Dated",
    body: "",
    priority: null,
    status: "todo",
    createdAt: iso(T0),
    updatedAt: iso(T0),
    startedAt: null,
    completedAt: null,
    deletedAt: null,
    due: "2026-12-15",
  };
  return JSON.stringify({
    schemaVersion: SCHEMA_VERSION + 1,
    projects: [],
    tasks: [task],
    purged: [],
    marker,
  });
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
    purged: new Map(),
  };
}

/** In-memory KV. `fail(op, key)` returning an Error makes that call throw it. */
export function memoryKV(
  fail?: (op: "get" | "set" | "remove", key: string) => Error | null,
): KV & { dump(): Record<string, string> } {
  const data = new Map<string, string>();
  const check = (op: "get" | "set" | "remove", key: string) => {
    const err = fail?.(op, key);
    if (err) throw err;
  };
  return {
    get(k) {
      check("get", k);
      return data.get(k) ?? null;
    },
    set(k, v) {
      check("set", k);
      data.set(k, v);
    },
    remove(k) {
      check("remove", k);
      data.delete(k);
    },
    keys: () => [...data.keys()],
    dump: () => Object.fromEntries(data),
  };
}
