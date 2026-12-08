// The device key (spec 6.1): a non-extractable AES-GCM key kept in IndexedDB that
// wraps the DEK locally, so the app opens without a prompt. The raw DEK never
// enters JavaScript on unlock: wrapKey and unwrapKey keep it inside WebCrypto.
import { nulJoined, randomBytes, u32be, type Bytes } from "./bytes";
import { ed25519FromSeed } from "./keys";

export interface DeviceRecord {
  accountId: string;
  kid: string;
  kgen: number;
  deviceKey: CryptoKey;
  n: Uint8Array;
  ct: Uint8Array;
}

export interface DeviceStore {
  load(): Promise<DeviceRecord | null>;
  save(r: DeviceRecord): Promise<void>;
  clear(): Promise<void>;
}

export function memoryDeviceStore(): DeviceStore {
  let record: DeviceRecord | null = null;
  return {
    load: async () => record,
    save: async (r) => {
      record = r;
    },
    clear: async () => {
      record = null;
    },
  };
}

const DB_NAME = "prune-sync";
const STORE = "device";
const KEY = "current";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function inStore<T>(
  mode: IDBTransactionMode,
  op: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** One record in database `prune-sync`, store `device`; the CryptoKey is a structured clone. */
export function idbDeviceStore(): DeviceStore {
  return {
    load: async () => {
      const r: DeviceRecord | undefined = await inStore("readonly", (s) => s.get(KEY));
      return r ?? null;
    },
    save: async (r) => {
      await inStore("readwrite", (s) => s.put(r, KEY));
    },
    clear: async () => {
      await inStore("readwrite", (s) => s.delete(KEY));
    },
  };
}

function deviceAad(accountId: string, kid: string, kgen: number): Bytes {
  return nulJoined("prune/v1/device", accountId, kid, u32be(kgen));
}

/**
 * Wraps the DEK under a fresh device key and stores it, replacing any earlier record.
 * `dek` must be extractable (WebCrypto wraps nothing else): the device lock is the
 * local wrapper, so locking is one of the brief "adding a wrapper" moments (6.1).
 */
export async function lockDek(
  store: DeviceStore,
  p: { dek: CryptoKey; accountId: string; kid: string; kgen: number },
): Promise<void> {
  const deviceKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "wrapKey",
    "unwrapKey",
  ]);
  const n = randomBytes(12);
  const params = { name: "AES-GCM", iv: n, additionalData: deviceAad(p.accountId, p.kid, p.kgen) };
  const ct = new Uint8Array(await crypto.subtle.wrapKey("raw", p.dek, deviceKey, params));
  await store.save({ accountId: p.accountId, kid: p.kid, kgen: p.kgen, deviceKey, n, ct });
}

/** The stored DEK of `accountId`, non-extractable unless asked; null when absent or damaged. */
export async function unlockDek(
  store: DeviceStore,
  accountId: string,
  opts?: { extractable?: boolean },
): Promise<{ dek: CryptoKey; kid: string; kgen: number } | null> {
  const r = await store.load();
  if (!r || r.accountId !== accountId) return null;
  try {
    const params = {
      name: "AES-GCM",
      iv: new Uint8Array(r.n),
      additionalData: deviceAad(r.accountId, r.kid, r.kgen),
    };
    const dek = await crypto.subtle.unwrapKey(
      "raw",
      new Uint8Array(r.ct),
      r.deviceKey,
      params,
      "AES-GCM",
      opts?.extractable ?? false,
      ["encrypt", "decrypt"],
    );
    return { dek, kid: r.kid, kgen: r.kgen };
  } catch {
    return null;
  }
}

/** The sync floor: IndexedDB, and Ed25519 from a 48-byte PKCS#8 seed (with its JWK export). */
export async function supportsSync(): Promise<boolean> {
  if (typeof indexedDB === "undefined" || !globalThis.crypto?.subtle) return false;
  try {
    await ed25519FromSeed(new Uint8Array(32));
    return true;
  } catch {
    return false;
  }
}
