// IndexedDB implementation of SyncStore. Non-extractable CryptoKeys are structured-cloned
// into the database, so the browser keeps the key material out of reach of scripts.
// There is no unit test here by design (no fake IndexedDB, no new dependency): its only
// logic is the shared, tested `nextState`; browser tests cover the rest.
import { nextState } from "./state";
import type { BoardState, Pending, StoredKeys, SyncStore } from "./types";

const DB_NAME = "prune-sync";
const PENDING_KEY = "current";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("keys");
      db.createObjectStore("state");
      db.createObjectStore("pending");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** Runs `work` in one transaction, resolves with its result once the transaction commits. */
async function run<T>(
  stores: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(stores, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
    });
    const result = await work(tx);
    await done;
    return result;
  } finally {
    db.close();
  }
}

/**
 * False only when this browser can list databases and ours is not there: then nothing was
 * ever saved, and opening it would create it for a visitor who never turned sync on.
 */
async function databaseExists(): Promise<boolean> {
  try {
    const list = await indexedDB.databases?.();
    return list === undefined || list.some((d) => d.name === DB_NAME);
  } catch {
    return true;
  }
}

export function idbStore(): SyncStore {
  return {
    saveKeys: (k: StoredKeys) =>
      run(["keys"], "readwrite", async (tx) => {
        await wrap(tx.objectStore("keys").put(k, k.boardId));
      }),
    loadKeys: (boardId) =>
      run(["keys"], "readonly", async (tx) => {
        const k = (await wrap(tx.objectStore("keys").get(boardId))) as StoredKeys | undefined;
        return k ?? null;
      }),
    loadState: (boardId) =>
      run(["state"], "readonly", async (tx) => {
        const s = (await wrap(tx.objectStore("state").get(boardId))) as BoardState | undefined;
        return s ?? null;
      }),
    advanceState: (boardId, next) =>
      run(["state"], "readwrite", async (tx) => {
        const store = tx.objectStore("state");
        const stored = ((await wrap(store.get(boardId))) as BoardState | undefined) ?? null;
        const merged = nextState(stored, next);
        await wrap(store.put(merged, boardId));
        return merged;
      }),
    deleteBoard: (boardId) =>
      run(["keys", "state"], "readwrite", async (tx) => {
        await Promise.all([
          wrap(tx.objectStore("keys").delete(boardId)),
          wrap(tx.objectStore("state").delete(boardId)),
        ]);
      }),
    loadPending: async () =>
      (await databaseExists())
        ? run(["pending"], "readonly", async (tx) => {
            const p = (await wrap(tx.objectStore("pending").get(PENDING_KEY))) as
              Pending | undefined;
            return p ?? null;
          })
        : null,
    savePending: (p) =>
      run(["pending"], "readwrite", async (tx) => {
        const store = tx.objectStore("pending");
        if (p) await wrap(store.put(p, PENDING_KEY));
        else await wrap(store.delete(PENDING_KEY));
      }),
  };
}
