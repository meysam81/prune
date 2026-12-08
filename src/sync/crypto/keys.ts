// Everything derives from the Recovery Kit secret with HKDF-SHA-256.
// boardId (public lookup), the Ed25519 signing key and the AES-256-GCM board key.
import { CryptoFailure, crockford, concat, fromHex, unb64u, utf8, type Bytes } from "./bytes";

export interface BoardKeys {
  /** 26 Crockford characters; what the server sees. */
  boardId: string;
  /** Raw 32-byte Ed25519 public key, sent as `k` on a create. */
  publicKey: Bytes;
  /** AES-256-GCM, non-extractable. */
  dek: CryptoKey;
  /** Ed25519, non-extractable. */
  signKey: CryptoKey;
}

// SHA-256("prune/v1/recovery"); the test re-derives it. Callers get no handle on it.
const RECOVERY_SALT = fromHex("d5dba09c284236dd07375912f081f370dd01e97074acb8043869f1f31fd8eefb");

/** PKCS#8 header of an Ed25519 private key; the 32-byte seed follows it. */
const PKCS8_ED25519 = fromHex("302e020100300506032b657004220420");

function requireLength(b: Uint8Array, n: number, what: string): void {
  if (b.length !== n) throw new RangeError(`${what} must be ${n} bytes`);
}

export async function hkdf(ikm: Bytes, salt: Bytes, info: string, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const params = { name: "HKDF", hash: "SHA-256", salt, info: utf8(info) };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, length * 8));
}

/**
 * Import the seed extractable, read the public key from the JWK `x`, drop that handle and
 * import again non-extractable for signing. The PKCS#8 buffer is zeroed afterwards.
 */
export async function ed25519FromSeed(
  seed: Uint8Array,
): Promise<{ publicKey: Bytes; signKey: CryptoKey }> {
  requireLength(seed, 32, "seed");
  const pkcs8 = concat(PKCS8_ED25519, seed);
  try {
    const readable = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
    const { x } = await crypto.subtle.exportKey("jwk", readable);
    if (!x) throw new TypeError("Ed25519 JWK without x");
    const signKey = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]);
    return { publicKey: unb64u(x), signKey };
  } finally {
    pkcs8.fill(0);
  }
}

/** The Ed25519 signing seed a kit derives (HKDF output, 32 bytes). */
export async function signSeedOf(secret: Uint8Array): Promise<Bytes> {
  requireLength(secret, 16, "kit secret");
  return hkdf(new Uint8Array(secret), RECOVERY_SALT.slice(), "prune/v1/rk/sign", 32);
}

/**
 * WebKit throws `DataError` when it imports an Ed25519 PKCS#8 key whose seed starts with a
 * zero byte; Chromium and Firefox accept every seed. The derivation cannot change, so the
 * kit generator never issues a kit that derives such a seed, and a typed kit that does is
 * refused here on every engine, before WebCrypto is called, so Chrome and Safari behave the
 * same: it cannot be a kit this app issued, i.e. a wrong kit (`CryptoFailure("format")`).
 * Only this kit path refuses it; `ed25519FromSeed` stays a plain raw-seed import.
 */
export async function deriveBoardKeys(secret: Uint8Array): Promise<BoardKeys> {
  requireLength(secret, 16, "kit secret");
  const ikm = new Uint8Array(secret);
  const salt = RECOVERY_SALT.slice();
  let seed: Bytes | undefined;
  let dekRaw: Bytes | undefined;
  try {
    const lookup = await hkdf(ikm, salt, "prune/v1/rk/lookup", 16);
    seed = await hkdf(ikm, salt, "prune/v1/rk/sign", 32);
    dekRaw = await hkdf(ikm, salt, "prune/v1/dek", 32);
    if (seed[0] === 0) throw new CryptoFailure("format");
    let imported: Awaited<ReturnType<typeof ed25519FromSeed>>;
    try {
      imported = await ed25519FromSeed(seed);
    } catch (err) {
      if (err instanceof DOMException && err.name === "DataError")
        throw new CryptoFailure("format");
      throw err;
    }
    const { publicKey, signKey } = imported;
    const dek = await crypto.subtle.importKey("raw", dekRaw, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
    return { boardId: crockford(lookup), publicKey, dek, signKey };
  } finally {
    ikm.fill(0);
    seed?.fill(0);
    dekRaw?.fill(0);
  }
}
