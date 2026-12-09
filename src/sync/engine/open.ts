import type { BoardDoc } from "../../board/lib/model";
import { SCHEMA_VERSION } from "../../board/lib/model";
import { migrateDoc } from "../../board/lib/migrations";
import { parseBoardDoc } from "../../board/lib/schema";
import { CryptoFailure } from "../crypto/bytes";
import { openBoard } from "../crypto/envelope";
import type { StoredKeys } from "../store/types";

export type Opened =
  { ok: true; doc: BoardDoc } | { ok: false; reason: "integrity" | "update" | "unreadable" };

/**
 * Decrypts a server envelope and checks it is a board this app can use, before it touches
 * local data. `schemaVersion` is read first: above this app's is `update`, never validated.
 * The envelope is server input and is not trusted.
 */
export async function openRemote(
  env: unknown,
  keys: Pick<StoredKeys, "boardId" | "dek">,
): Promise<Opened> {
  let plain: unknown;
  try {
    plain = await openBoard(env, keys.dek, keys.boardId);
  } catch (err) {
    if (err instanceof CryptoFailure) return { ok: false, reason: "integrity" };
    throw err;
  }
  if (typeof plain !== "object" || plain === null || Array.isArray(plain)) {
    return { ok: false, reason: "unreadable" };
  }
  const version = (plain as Record<string, unknown>).schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { ok: false, reason: "unreadable" };
  }
  if (version > SCHEMA_VERSION) return { ok: false, reason: "update" };
  let doc: unknown = plain;
  if (version < SCHEMA_VERSION) {
    try {
      doc = migrateDoc(plain, version);
    } catch {
      return { ok: false, reason: "unreadable" };
    }
  }
  const parsed = parseBoardDoc(doc);
  return parsed ? { ok: true, doc: parsed } : { ok: false, reason: "unreadable" };
}
