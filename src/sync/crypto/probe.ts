// Run-time check that this browser can sync: WebCrypto Ed25519 whose keys
// survive a trip through IndexedDB. Never rejects; false means "Sync needs a newer browser".
export interface ProbeDeps {
  generate?: () => Promise<CryptoKeyPair>;
  roundTrip?: (k: CryptoKeyPair) => Promise<CryptoKeyPair>;
}

const PROBE_DB = "prune-probe";

/** A store that never answers (a hung open, a blocked profile) must not hang the dialog. */
export const PROBE_TIMEOUT_MS = 5_000;

function defaultGenerate(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as Promise<CryptoKeyPair>;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Writes the pair into a throwaway database, reads it back, deletes the database. */
async function defaultRoundTrip(pair: CryptoKeyPair): Promise<CryptoKeyPair> {
  const open = indexedDB.open(PROBE_DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore("k");
  const db = await request(open);
  try {
    const tx = db.transaction("k", "readwrite");
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    });
    tx.objectStore("k").put(pair, "pair");
    await done;
    return (await request(
      db.transaction("k", "readonly").objectStore("k").get("pair"),
    )) as CryptoKeyPair;
  } finally {
    db.close();
    indexedDB.deleteDatabase(PROBE_DB);
  }
}

async function check(deps: ProbeDeps): Promise<boolean> {
  const pair = await (deps.generate ?? defaultGenerate)();
  const back = await (deps.roundTrip ?? defaultRoundTrip)(pair);
  const message = new TextEncoder().encode("prune/v1/probe");
  const sig = await crypto.subtle.sign("Ed25519", back.privateKey, message);
  return crypto.subtle.verify("Ed25519", back.publicKey, sig, message);
}

export async function probeSync(deps: ProbeDeps = {}): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([check(deps), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
