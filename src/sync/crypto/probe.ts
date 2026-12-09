// Run-time check that this browser can sync: WebCrypto Ed25519 whose keys
// survive a trip through IndexedDB. Never rejects. true: it can. false: it definitely cannot
// ("Sync needs a newer browser"). null: unknown (a timeout, a store that threw), so the caller
// must not remember it.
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

/**
 * The only errors that mean "this browser cannot do it": an unknown algorithm (NotSupportedError),
 * unusable usages (SyntaxError), a key that cannot sign (InvalidAccessError). Anything else, an
 * OperationError above all (WebKit throws it from generateKey now and then), is transient.
 */
const DEFINITE_NO = new Set(["NotSupportedError", "SyntaxError", "InvalidAccessError"]);
const isNo = (err: unknown): boolean => err instanceof DOMException && DEFINITE_NO.has(err.name);

const CRYPTO_ATTEMPTS = 3;

/** Runs one crypto call, again after a transient failure; a definite no or the last error throws. */
async function retryCrypto<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (isNo(err) || attempt >= CRYPTO_ATTEMPTS) throw err;
    }
  }
}

/** True or false is an answer; null is "could not tell" (see `probeSync`). */
async function check(deps: ProbeDeps): Promise<boolean | null> {
  if (!deps.roundTrip && typeof indexedDB === "undefined") return false;
  if (!deps.generate && typeof crypto?.subtle === "undefined") return false;
  let pair: CryptoKeyPair;
  try {
    pair = await retryCrypto(deps.generate ?? defaultGenerate);
  } catch (err) {
    return isNo(err) ? false : null;
  }
  let back: CryptoKeyPair;
  try {
    back = await (deps.roundTrip ?? defaultRoundTrip)(pair);
  } catch (err) {
    // Keys that cannot be stored will never work; any other failure may be a busy store.
    return err instanceof DOMException && err.name === "DataCloneError" ? false : null;
  }
  const message = new TextEncoder().encode("prune/v1/probe");
  try {
    const sig = await retryCrypto(() => crypto.subtle.sign("Ed25519", back.privateKey, message));
    return await retryCrypto(() => crypto.subtle.verify("Ed25519", back.publicKey, sig, message));
  } catch (err) {
    return isNo(err) ? false : null;
  }
}

export async function probeSync(deps: ProbeDeps = {}): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([check(deps), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
