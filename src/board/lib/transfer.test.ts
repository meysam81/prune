import { describe, expect, test } from "vitest";
import { MSG } from "./messages";
import { SCHEMA_VERSION, iso, toDoc, type Project, type Task } from "./model";
import { exportDoc, parseImport } from "./transfer";
import { DAY, HOUR, T0, boardOf, makeProject, makeTask } from "./test-fixtures";

const NOW = T0 + DAY;
const P = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** A live task in a project, and a deleted task in Inbox. */
const board = () =>
  boardOf(
    [
      makeTask({ id: A, projectId: P, title: "Live" }),
      makeTask({ id: B, title: "Gone", updatedAt: iso(T0 + HOUR), deletedAt: iso(T0 + HOUR) }),
    ],
    [makeProject({ id: P, name: "Work" })],
  );

interface ExportFile {
  app?: string;
  schemaVersion: number;
  exportedAt: string;
  projects: Project[];
  tasks: Task[];
  purged?: unknown;
}

/** The exported file as an object, so each case changes one thing. */
const file = (): ExportFile => JSON.parse(exportDoc(board(), NOW).json) as ExportFile;

const bytes = (text: string) => new TextEncoder().encode(text).length;

function importText(text: string, now = NOW) {
  return parseImport(text, bytes(text), now);
}

const importFile = (v: unknown, now = NOW) => importText(JSON.stringify(v), now);

describe("exportDoc", () => {
  test("names the file by the local date", () => {
    // 22:30 UTC on the 6th is 00:30 on the 7th in Tallinn.
    const now = Date.parse("2026-12-06T22:30:00.000Z");
    expect(exportDoc(board(), now).filename).toBe("prune-2026-12-07.json");
  });

  test("writes the envelope with 2-space indent, deleted records included", () => {
    const b = board();
    const { json } = exportDoc(b, NOW);
    const parsed = JSON.parse(json) as ExportFile;
    expect(Object.keys(parsed)).toEqual([
      "app",
      "schemaVersion",
      "exportedAt",
      "projects",
      "tasks",
      "purged",
    ]);
    expect(parsed).toEqual({
      app: "prune",
      schemaVersion: SCHEMA_VERSION,
      exportedAt: iso(NOW),
      projects: [...b.projects.values()],
      tasks: [...b.tasks.values()],
      purged: [],
    });
    expect(parsed.tasks.find((t) => t.id === B)?.deletedAt).toBe(iso(T0 + HOUR));
    expect(json).toBe(JSON.stringify(parsed, null, 2));
  });

  test("its JSON imports as the board's own document, without the envelope keys", () => {
    const b = board();
    const { json } = exportDoc(b, NOW);
    expect(parseImport(json, bytes(json), NOW)).toEqual({ ok: true, doc: toDoc(b) });
  });

  test("a board with two purge entries exports them", () => {
    const b = board();
    b.purged.set("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", iso(T0 + HOUR));
    b.purged.set("ffffffff-ffff-4fff-8fff-ffffffffffff", iso(T0 + 2 * HOUR));
    const { json } = exportDoc(b, NOW);
    expect((JSON.parse(json) as ExportFile).purged).toEqual([
      { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", at: iso(T0 + HOUR) },
      { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", at: iso(T0 + 2 * HOUR) },
    ]);
  });
});

describe("parseImport", () => {
  test("rejects a file over 32 MB before reading it; exactly 32 MiB is accepted", () => {
    const { json } = exportDoc(board(), NOW);
    expect(parseImport(json, 32 * 1024 * 1024 + 1, NOW)).toEqual({
      ok: false,
      error: "This file is over 32 MB, so it isn't a prune export.",
    });
    expect(parseImport(json, 32 * 1024 * 1024, NOW).ok).toBe(true);
  });

  test.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["an array", "[]"],
  ])("rejects %s", (_, text) => {
    expect(importText(text)).toEqual({ ok: false, error: MSG.importInvalid });
  });

  test("rejects a file without app, or from another app", () => {
    const f = file();
    delete f.app;
    expect(importFile(f)).toEqual({ ok: false, error: MSG.importInvalid });
    expect(importFile({ ...file(), app: "other" })).toEqual({
      ok: false,
      error: MSG.importInvalid,
    });
  });

  test("a newer schemaVersion gets the newer-version message, whatever its shape", () => {
    expect(importFile({ ...file(), schemaVersion: SCHEMA_VERSION + 1 })).toEqual({
      ok: false,
      error: MSG.newer,
    });
    expect(importFile({ app: "prune", schemaVersion: SCHEMA_VERSION + 1 })).toEqual({
      ok: false,
      error: MSG.newer,
    });
    // Not a prune file at all, so not a newer prune file either.
    expect(importFile({ schemaVersion: SCHEMA_VERSION + 1 })).toEqual({
      ok: false,
      error: MSG.importInvalid,
    });
  });

  test("a v1 file is migrated: v2 doc with an empty purge list", () => {
    const { purged: _purged, ...v1 } = file();
    const r = importFile({ ...v1, schemaVersion: 1 });
    expect(r).toMatchObject({ ok: true, doc: { schemaVersion: SCHEMA_VERSION, purged: [] } });
  });

  test("a v2 file imports with due: null at the current version", () => {
    const f = file();
    const tasks = f.tasks.map(({ due: _due, ...t }) => t);
    const r = importFile({ ...f, schemaVersion: 2, tasks });
    expect(r).toMatchObject({ ok: true, doc: { schemaVersion: SCHEMA_VERSION } });
    if (r.ok) expect(r.doc.tasks.map((t) => t.due)).toEqual([null, null]);
  });

  test("a current file keeps its dates, and a date far in the future is not a timestamp", () => {
    const f = file();
    f.tasks[0] = { ...f.tasks[0]!, due: "9999-12-31" };
    const r = importFile(f);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.doc.tasks.find((t) => t.id === A)?.due).toBe("9999-12-31");
  });

  test("a file with a date that does not exist is invalid", () => {
    const f = file();
    f.tasks[0] = { ...f.tasks[0]!, due: "2026-02-30" };
    expect(importFile(f)).toEqual({ ok: false, error: MSG.importInvalid });
  });

  test.each([0, 1.5, "2", null, Number.NaN])("schemaVersion %j is invalid, never a throw", (v) => {
    expect(importFile({ ...file(), schemaVersion: v })).toEqual({
      ok: false,
      error: MSG.importInvalid,
    });
  });

  test("a v2 file's purge list is dropped: an import never removes local records", () => {
    const entry = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", at: iso(T0 + HOUR) };
    const r = importFile({ ...file(), purged: [entry] });
    expect(r).toMatchObject({ ok: true, doc: { purged: [] } });
  });

  test.each<[string, (f: ExportFile) => void]>([
    ["duplicate task ids", (f) => void f.tasks.push({ ...f.tasks[0]! })],
    ["completedAt set while todo", (f) => void (f.tasks[0]!.completedAt = iso(T0 + HOUR))],
    ["task id __proto__", (f) => void (f.tasks[0]!.id = "__proto__")],
    ["a missing tasks array", (f) => void delete (f as Partial<ExportFile>).tasks],
  ])("rejects %s", (_, change) => {
    const f = file();
    change(f);
    expect(importFile(f)).toEqual({ ok: false, error: MSG.importInvalid });
  });

  // Each case moves one timestamp and keeps the section 4 invariants.
  test.each<[string, (f: ExportFile, at: string) => void]>([
    ["task updatedAt", (f, at) => void (f.tasks[0]!.updatedAt = at)],
    [
      "task startedAt",
      (f, at) => void Object.assign(f.tasks[0]!, { status: "doing", startedAt: at }),
    ],
    [
      "task completedAt",
      (f, at) => void Object.assign(f.tasks[0]!, { status: "done", completedAt: at }),
    ],
    ["task deletedAt", (f, at) => void (f.tasks[0]!.deletedAt = at)],
    ["project updatedAt", (f, at) => void (f.projects[1]!.updatedAt = at)],
    ["project deletedAt", (f, at) => void (f.projects[1]!.deletedAt = at)],
  ])("%s: now + 25 h is rejected, now + 23 h is accepted", (_, change) => {
    const late = file();
    change(late, iso(NOW + 25 * HOUR));
    expect(importFile(late)).toEqual({ ok: false, error: MSG.importInvalid });

    const fine = file();
    change(fine, iso(NOW + 23 * HOUR));
    expect(importFile(fine).ok).toBe(true);
  });

  test("a timestamp exactly now + 24 h is accepted", () => {
    const f = file();
    f.tasks[0]!.updatedAt = iso(NOW + DAY);
    expect(importFile(f).ok).toBe(true);
  });
});
