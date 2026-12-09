import type { BoardDoc } from "../../board/lib/model";
import type { Envelope } from "../crypto/envelope";
import type { BoardState, StoredKeys } from "../store/types";
import { openRemote } from "./open";
import type { BoardPort, MergeOutcome } from "./types";
import type { SyncStore } from "../store/types";

export type Taken =
  | { kind: "ok"; state: BoardState; doc: BoardDoc; rollback: boolean; changed: boolean }
  | { kind: "problem"; reason: "integrity" | "update" | "unreadable" }
  | { kind: "refused"; reason: Extract<MergeOutcome, { kind: "failed" }>["reason"] };

/**
 * Takes a server envelope into this device: opens it, merges it into the local board and only
 * then saves the sync state, so a merge the store refuses cannot hide the document behind a 304.
 */
export async function takeRemote(
  deps: { store: SyncStore; port: BoardPort },
  keys: Pick<StoredKeys, "boardId" | "dek">,
  state: BoardState | null,
  env: Envelope,
): Promise<Taken> {
  const opened = await openRemote(env, keys);
  if (!opened.ok) return { kind: "problem", reason: opened.reason };
  const outcome = deps.port.mergeRemote(opened.doc);
  if (outcome.kind === "failed") return { kind: "refused", reason: outcome.reason };
  const saved = await deps.store.advanceState(keys.boardId, {
    maxSeenVer: Math.max(state?.maxSeenVer ?? 0, env.ver),
    lastServerVer: env.ver,
    lastServerDoc: opened.doc,
    lastServerNonce: env.n,
  });
  return {
    kind: "ok",
    state: saved,
    doc: opened.doc,
    rollback: env.ver < (state?.maxSeenVer ?? 0),
    changed: outcome.kind === "changed",
  };
}
