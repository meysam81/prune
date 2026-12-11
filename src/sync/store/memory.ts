import { nextState } from "./state";
import type { BoardState, Pending, StoredKeys, SyncStore } from "./types";

/**
 * In-memory store: for tests, and for prune-mcp, which keeps nothing on disk. `beforeWrite(op)` runs before every write; a throw there
 * leaves earlier writes in place and the failed one absent (the crash tests use it).
 */
export function memoryStore(opts: { beforeWrite?: (op: string) => void } = {}): SyncStore {
  const keys = new Map<string, StoredKeys>();
  const states = new Map<string, BoardState>();
  let pending: Pending | null = null;
  const before = (op: string) => opts.beforeWrite?.(op);

  return {
    async saveKeys(k) {
      before("saveKeys");
      keys.set(k.boardId, k);
    },
    async loadKeys(boardId) {
      return keys.get(boardId) ?? null;
    },
    async loadState(boardId) {
      const s = states.get(boardId);
      return s ? structuredClone(s) : null;
    },
    async advanceState(boardId, next) {
      before("advanceState");
      const merged = nextState(states.get(boardId) ?? null, structuredClone(next));
      states.set(boardId, merged);
      return structuredClone(merged);
    },
    async deleteBoard(boardId) {
      before("deleteBoard");
      keys.delete(boardId);
      states.delete(boardId);
    },
    async loadPending() {
      return pending ? structuredClone(pending) : null;
    },
    async savePending(p) {
      before("savePending");
      pending = p ? structuredClone(p) : null;
    },
  };
}
