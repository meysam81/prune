// Starts sync in the page. Loaded only by the sync build (`__PRUNE_SYNC__`); the default
// build never reaches this file.
import { clock } from "./clock";
import { useBoardStore } from "../board/stores/board";
import { useSyncStore } from "./stores/sync";

/** Initialises the board store with the corrected clock, then the sync store. Returns a stop function. */
export function bootSync(): () => void {
  const board = useBoardStore();
  board.init({ now: clock.now });
  const sync = useSyncStore();
  sync.init({
    port: {
      doc: board.docSnapshot,
      mergeRemote: board.mergeRemote,
      onChange: board.onLocalChange,
      writable: () => board.canEdit,
    },
    toast: board.notify,
  });
  return () => sync.stop();
}
