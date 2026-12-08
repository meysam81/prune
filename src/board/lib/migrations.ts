import { SCHEMA_VERSION } from "./model";

export type Migration = (doc: unknown) => unknown;

/** `MIGRATIONS[v]` turns a version-v doc into a version-(v + 1) doc. */
export const MIGRATIONS: Record<number, Migration> = {
  1: (d) => ({ ...(d as object), schemaVersion: 2, purged: [] }),
};

/** Brings a version-`from` doc up to `SCHEMA_VERSION`; throws when a step is missing. */
export function migrateDoc(doc: unknown, from: number): unknown {
  let out = doc;
  for (let v = from; v < SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`no migration from schema version ${v}`);
    out = step(out);
  }
  return out;
}
