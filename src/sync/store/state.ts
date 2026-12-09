import type { BoardState } from "./types";

/**
 * What `advanceState` stores. `maxSeenVer` never goes down (a replayed older board must
 * stay detectable); the server snapshot is whatever the caller last saw. Pure: the memory
 * and IndexedDB stores both call it, because IndexedDB has no unit test here.
 */
export function nextState(stored: BoardState | null, given: BoardState): BoardState {
  return {
    maxSeenVer: Math.max(stored?.maxSeenVer ?? 0, given.maxSeenVer),
    lastServerVer: given.lastServerVer,
    lastServerDoc: given.lastServerDoc,
    lastServerNonce: given.lastServerNonce,
  };
}
