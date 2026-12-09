import { z } from "zod";
import { isDueDate } from "./due";
import {
  DEFAULT_PREFS,
  INBOX_ID,
  LIMITS,
  SCHEMA_VERSION,
  type BoardDoc,
  type PurgeEntry,
  type Prefs,
  type Project,
  type Task,
} from "./model";

// Zod 4 otherwise probes `new Function`, which the CSP reports.
z.config({ jitless: true });

const ms = (s: string) => Date.parse(s);

const timestamp = z.iso
  .datetime({ precision: 3 })
  .refine((s) => !Number.isNaN(ms(s)) && new Date(s).toISOString() === s, "not a real timestamp");

const trimmed = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s === s.trim(), "must be trimmed");

const priority = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export const taskSchema = z
  .strictObject({
    id: z.uuid(),
    projectId: z.union([z.literal(INBOX_ID), z.uuid()]),
    title: trimmed(LIMITS.title),
    body: z.string().max(LIMITS.body),
    priority: priority.nullable(),
    status: z.enum(["todo", "doing", "done"]),
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: timestamp.nullable(),
    completedAt: timestamp.nullable(),
    deletedAt: timestamp.nullable(),
    due: z.string().refine(isDueDate, "not a real date").nullable(),
  })
  // completedAt is non-null exactly when status is "done"
  .refine(
    (t) => (t.completedAt !== null) === (t.status === "done"),
    "completedAt must match status",
  )
  // createdAt <= updatedAt
  .refine((t) => ms(t.createdAt) <= ms(t.updatedAt), "updatedAt before createdAt")
  // startedAt and completedAt, when set, are >= createdAt
  .refine(
    (t) => t.startedAt === null || ms(t.startedAt) >= ms(t.createdAt),
    "startedAt before createdAt",
  )
  .refine(
    (t) => t.completedAt === null || ms(t.completedAt) >= ms(t.createdAt),
    "completedAt before createdAt",
  );

export const projectSchema = z
  .strictObject({
    id: z.union([z.literal(INBOX_ID), z.uuid()]),
    name: trimmed(LIMITS.projectName),
    createdAt: timestamp,
    updatedAt: timestamp,
    deletedAt: timestamp.nullable(),
  })
  .refine((p) => ms(p.createdAt) <= ms(p.updatedAt), "updatedAt before createdAt");

export const purgeEntrySchema = z.strictObject({
  // a uuid, so the Inbox (`INBOX_ID`) is rejected
  id: z.uuid(),
  at: timestamp,
});

const uniqueIds = (rows: readonly { id: string }[]) =>
  new Set(rows.map((r) => r.id)).size === rows.length;

export const boardDocSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    projects: z.array(projectSchema),
    tasks: z.array(taskSchema),
    purged: z.array(purgeEntrySchema),
  })
  // ids are unique within projects and within tasks
  .superRefine((d, ctx) => {
    if (!uniqueIds(d.projects))
      ctx.addIssue({ code: "custom", path: ["projects"], message: "duplicate project id" });
    if (!uniqueIds(d.tasks))
      ctx.addIssue({ code: "custom", path: ["tasks"], message: "duplicate task id" });
    if (!uniqueIds(d.purged))
      ctx.addIssue({ code: "custom", path: ["purged"], message: "duplicate purge id" });
  });

export function parseBoardDoc(v: unknown): BoardDoc | null {
  const r = boardDocSchema.safeParse(v);
  return r.success ? r.data : null;
}

function keepValid<T extends { id: string }>(
  rows: unknown[],
  schema: z.ZodType<T>,
): { kept: T[]; dropped: number } {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const row of rows) {
    const r = schema.safeParse(row);
    if (!r.success || seen.has(r.data.id)) continue;
    seen.add(r.data.id);
    kept.push(r.data);
  }
  return { kept, dropped: rows.length - kept.length };
}

/** Keeps every record that passes its own schema; drops the rest (later duplicate ids included). */
export function salvageBoardDoc(v: unknown): { doc: BoardDoc; dropped: number } | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  if (!("schemaVersion" in v) || !("projects" in v) || !("tasks" in v)) return null;
  if (!Array.isArray(v.projects) || !Array.isArray(v.tasks)) return null;
  const projects = keepValid<Project>(v.projects, projectSchema);
  const tasks = keepValid<Task>(v.tasks, taskSchema);
  const purged = keepValid<PurgeEntry>(
    "purged" in v && Array.isArray(v.purged) ? v.purged : [],
    purgeEntrySchema,
  );
  return {
    doc: {
      schemaVersion: SCHEMA_VERSION,
      projects: projects.kept,
      tasks: tasks.kept,
      purged: purged.kept,
    },
    dropped: projects.dropped + tasks.dropped + purged.dropped,
  };
}

const prefsSchema = z.object({
  view: z.string(),
  hideDone: z.boolean(),
  lastExportAt: timestamp.nullable(),
  persisted: z.boolean().nullable(),
  remind: z.boolean(),
  remindedOn: z.string().refine(isDueDate, "not a real date").nullable(),
});

/** Field by field: each invalid or missing field falls back to its default. */
export function parsePrefs(v: unknown): Prefs {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ...DEFAULT_PREFS };
  const out: Prefs = { ...DEFAULT_PREFS };
  for (const key of Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]) {
    const r = prefsSchema.shape[key].safeParse((v as Record<string, unknown>)[key]);
    if (r.success) (out[key] as unknown) = r.data;
  }
  return out;
}
