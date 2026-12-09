import type { BoardDoc } from "../../board/lib/model";

export interface StoredKeys {
  boardId: string;
  publicKey: Uint8Array;
  dek: CryptoKey;
  signKey: CryptoKey;
}

export interface BoardState {
  maxSeenVer: number;
  lastServerVer: number;
  lastServerDoc: BoardDoc | null;
  /** The `n` of the envelope behind `lastServerDoc`; `null` when none, or a record that predates it. */
  lastServerNonce: string | null;
}

export type Pending =
  | { kind: "create"; boardId: string }
  | {
      kind: "rotation";
      oldBoardId: string;
      newBoardId: string;
      phase: "creating" | "deleting-old" | "dropping-new";
    };

export interface SyncStore {
  saveKeys(k: StoredKeys): Promise<void>;
  loadKeys(boardId: string): Promise<StoredKeys | null>;
  loadState(boardId: string): Promise<BoardState | null>;
  /** One readwrite transaction: stored maxSeenVer = max(stored, given); the server snapshot is last-writer-wins. Returns what is now stored. */
  advanceState(boardId: string, next: BoardState): Promise<BoardState>;
  /** Keys and state, one transaction. */
  deleteBoard(boardId: string): Promise<void>;
  loadPending(): Promise<Pending | null>;
  savePending(p: Pending | null): Promise<void>;
}
