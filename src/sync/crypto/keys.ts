// Keys of spec 6.1: the Recovery Kit's derived keys (HKDF-SHA-256 and Ed25519
// from a seed), the key-encryption keys that wrap the DEK, and the DEK itself.
import { CryptoFailure, concat, fromHex, nulJoined, unb64u, utf8, type Bytes } from "./bytes";

export type KitPurpose = "create" | "signin" | "stepup" | "replace";

/** A key-encryption key: AES-GCM to wrap the DEK, HMAC for the key commitment (6.2). */
export interface Kek {
  aes: CryptoKey;
  commit: CryptoKey;
}

export interface KitKeys {
  lookupId: Bytes;
  publicKey: Bytes;
  kek: Kek;
  sign(purpose: KitPurpose, origin: string, challenge: Uint8Array): Promise<Bytes>;
}

/** The kit's raw HKDF outputs; exported for the frozen test vectors. */
export interface KitBytes {
  lookupId: Bytes;
  signSeed: Bytes;
  kekRaw: Bytes;
}

export interface Ed25519Signer {
  publicKey: Bytes;
  sign(message: Uint8Array): Promise<Bytes>;
}

// Pinned protocol constants stay private: callers get copies, so nothing can change them.
// SHA-256("prune/v1/prf") and SHA-256("prune/v1/recovery"); tests re-derive both.
const PRF_INPUT = fromHex("d7d1749bbd3363dcadef5502ad02fac4188e0018d3519cafe37b60994fb620f2");

const RECOVERY_SALT = fromHex("d5dba09c284236dd07375912f081f370dd01e97074acb8043869f1f31fd8eefb");

/** The one app-wide PRF input, SHA-256("prune/v1/prf"): a fresh copy per call. */
export function prfInput(): Bytes {
  return PRF_INPUT.slice();
}

/** The kit's fixed HKDF salt, SHA-256("prune/v1/recovery"): a fresh copy per call. */
export function recoverySalt(): Bytes {
  return RECOVERY_SALT.slice();
}

/** PKCS#8 header of an Ed25519 private key; the 32-byte seed follows it. */
const PKCS8_ED25519 = fromHex("302e020100300506032b657004220420");

const AES_GCM = { name: "AES-GCM", length: 256 } as const;

function requireLength(b: Uint8Array, n: number, what: string): void {
  if (b.length !== n) throw new RangeError(`${what} must be ${n} bytes`);
}

export async function hkdf(ikm: Bytes, salt: Bytes, info: string, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const params = { name: "HKDF", hash: "SHA-256", salt, info: utf8(info) };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, length * 8));
}

/** The message a kit key signs (index 4.5). The challenge comes from the server. */
export function kitMessage(purpose: KitPurpose, origin: string, challenge: Uint8Array): Bytes {
  if (challenge.length !== 32) throw new CryptoFailure("format");
  return nulJoined("go-auth/keyproof/v1", purpose, origin, challenge);
}

export async function ed25519FromSeed(seed: Uint8Array): Promise<Ed25519Signer> {
  requireLength(seed, 32, "seed");
  // Spec 6.1 reads the public key from an extractable import's JWK `x`; that handle is
  // dropped at once and signing uses a second, non-extractable import.
  const pkcs8 = concat(PKCS8_ED25519, seed);
  let publicKey: Bytes;
  let key: CryptoKey;
  try {
    const readable = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
    const { x } = await crypto.subtle.exportKey("jwk", readable);
    if (!x) throw new TypeError("Ed25519 JWK without x");
    publicKey = unb64u(x);
    key = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]);
  } finally {
    pkcs8.fill(0);
  }
  return {
    publicKey,
    sign: async (m) => new Uint8Array(await crypto.subtle.sign("Ed25519", key, new Uint8Array(m))),
  };
}

export async function makeKek(raw: Uint8Array): Promise<Kek> {
  requireLength(raw, 32, "KEK");
  const ikm = new Uint8Array(raw);
  const commitRaw = await hkdf(ikm, new Uint8Array(0), "prune/v1/commit", 32);
  try {
    const hmac = { name: "HMAC", hash: "SHA-256" };
    return {
      aes: await crypto.subtle.importKey("raw", ikm, "AES-GCM", false, ["encrypt", "decrypt"]),
      commit: await crypto.subtle.importKey("raw", commitRaw, hmac, false, ["sign"]),
    };
  } finally {
    ikm.fill(0);
    commitRaw.fill(0);
  }
}

/** KEK of a passkey: HKDF(prf.results.first, the wrapper's salt, "prune/v1/kek/prf"). */
export async function prfKek(prfOutput: Uint8Array, salt: Uint8Array): Promise<Kek> {
  requireLength(prfOutput, 32, "PRF output");
  if (salt.length !== 32) throw new CryptoFailure("format"); // the wrapper's, from the server
  const raw = await hkdf(new Uint8Array(prfOutput), new Uint8Array(salt), "prune/v1/kek/prf", 32);
  try {
    return await makeKek(raw);
  } finally {
    raw.fill(0);
  }
}

export async function deriveKitBytes(secret: Uint8Array): Promise<KitBytes> {
  requireLength(secret, 16, "kit secret");
  const ikm = new Uint8Array(secret);
  try {
    return {
      lookupId: await hkdf(ikm, RECOVERY_SALT, "prune/v1/rk/lookup", 16),
      signSeed: await hkdf(ikm, RECOVERY_SALT, "prune/v1/rk/sign", 32),
      kekRaw: await hkdf(ikm, RECOVERY_SALT, "prune/v1/kek/recovery", 32),
    };
  } finally {
    ikm.fill(0);
  }
}

export async function deriveKit(secret: Uint8Array): Promise<KitKeys> {
  const { lookupId, signSeed, kekRaw } = await deriveKitBytes(secret);
  try {
    const signer = await ed25519FromSeed(signSeed);
    return {
      lookupId,
      publicKey: signer.publicKey,
      kek: await makeKek(kekRaw),
      sign: async (purpose, origin, challenge) =>
        signer.sign(kitMessage(purpose, origin, challenge)),
    };
  } finally {
    signSeed.fill(0);
    kekRaw.fill(0);
  }
}

/** A fresh DEK, extractable so it can be wrapped; use `asNonExtractable` for everyday use. */
export function newDek(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(AES_GCM, true, ["encrypt", "decrypt"]);
}

export async function asNonExtractable(dek: CryptoKey): Promise<CryptoKey> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", dek));
  try {
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  } finally {
    raw.fill(0);
  }
}
