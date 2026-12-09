import { MSG } from "./messages";
import { migrateDoc } from "./migrations";
import { LIMITS, SCHEMA_VERSION, iso, toDoc, type Board, type BoardDoc, type Task } from "./model";
import { boardDocSchema } from "./schema";
import { localDate } from "./time";

export type ImportResult = { ok: true; doc: BoardDoc } | { ok: false; error: string };

/** How far ahead of this device's clock a file's timestamps may be. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

export function exportDoc(b: Board, now: number): { filename: string; json: string } {
  const doc = toDoc(b);
  const file = {
    app: "prune",
    schemaVersion: doc.schemaVersion,
    exportedAt: iso(now),
    projects: doc.projects,
    tasks: doc.tasks,
    purged: doc.purged,
  };
  return { filename: `prune-${localDate(now)}.json`, json: JSON.stringify(file, null, 2) };
}

/** Every timestamp field; a Project has no `startedAt` or `completedAt`. */
const stamps = (r: Partial<Task>) => [
  r.createdAt,
  r.updatedAt,
  r.startedAt,
  r.completedAt,
  r.deletedAt,
];

function fromTheFuture(doc: BoardDoc, now: number): boolean {
  const limit = now + FUTURE_SLACK_MS;
  return [...doc.projects, ...doc.tasks].some((r) =>
    stamps(r).some((s) => typeof s === "string" && Date.parse(s) > limit),
  );
}

export function parseImport(text: string, bytes: number, now: number): ImportResult {
  if (bytes > LIMITS.importBytes) return { ok: false, error: MSG.importTooBig };
  const invalid: ImportResult = { ok: false, error: MSG.importInvalid };

  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return invalid;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return invalid;
  const f = v as Record<string, unknown>;
  if (f.app !== "prune") return invalid;
  // Checked before the schema: a newer file may have any shape.
  if (typeof f.schemaVersion === "number" && f.schemaVersion > SCHEMA_VERSION) {
    return { ok: false, error: MSG.newer };
  }

  // The envelope keys (`app`, `exportedAt`) stay behind: the schema is strict.
  // An import never removes local records, so the file's `purged` list is ignored.
  let body: unknown = {
    schemaVersion: f.schemaVersion,
    projects: f.projects,
    tasks: f.tasks,
    purged: [],
  };
  // Any older export is brought forward; a version that is not a whole number is left to the schema.
  const from = f.schemaVersion;
  if (typeof from === "number" && Number.isInteger(from) && from >= 1 && from < SCHEMA_VERSION) {
    try {
      body = migrateDoc(body, from);
    } catch {
      return invalid;
    }
  }
  const r = boardDocSchema.safeParse(body);
  if (!r.success || fromTheFuture(r.data, now)) return invalid;
  return { ok: true, doc: r.data };
}
