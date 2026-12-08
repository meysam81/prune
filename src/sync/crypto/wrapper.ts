// DEK wrappers (spec 6.2, index 4.3): AES-256-GCM under a KEK, with a key
// commitment `kc` that is checked before anything is decrypted.
import {
  CryptoFailure,
  b64u,
  concat,
  ctEqual,
  isId,
  nulJoined,
  randomBytes,
  u32be,
  unb64uMax,
  type Bytes,
} from "./bytes";
import type { Kek } from "./keys";

export type WrapperKind = "prf" | "recovery";

/** Wire shape of index 4.3; binary fields are base64url. */
export interface Wrapper {
  id: string;
  kind: WrapperKind;
  credentialId?: string;
  kid: string;
  kgen: number;
  v: 1;
  salt?: string;
  n: string;
  ct: string;
  kc: string;
}

export { CryptoFailure, type CryptoFailureReason } from "./bytes";

const DEK_BYTES = 32;
const TAG_BYTES = 16;

export function wrapperAad(
  accountId: string,
  id: string,
  kind: WrapperKind,
  kid: string,
  kgen: number,
): Bytes {
  return nulJoined("prune/v1/wrap", accountId, id, kind, kid, u32be(kgen));
}

/** kc = HMAC-SHA-256(commit key, n || tag || aad)[0:16] */
async function commitment(kek: Kek, n: Bytes, tag: Uint8Array, aad: Bytes): Promise<Bytes> {
  const mac = await crypto.subtle.sign("HMAC", kek.commit, concat(n, tag, aad));
  return new Uint8Array(mac, 0, 16);
}

/** `dek` must be extractable: only a flow adding a wrapper or replacing keys holds one. */
export async function wrapDek(p: {
  dek: CryptoKey;
  kek: Kek;
  kind: WrapperKind;
  id: string;
  accountId: string;
  kid: string;
  kgen: number;
  credentialId?: string;
  salt?: Uint8Array;
}): Promise<Wrapper> {
  const prf = p.kind === "prf";
  if (prf !== (p.credentialId !== undefined) || prf !== (p.salt !== undefined)) {
    throw new TypeError("credentialId and salt come with a prf wrapper, and only with one");
  }
  if (p.salt && p.salt.length !== 32) throw new RangeError("salt must be 32 bytes");
  if (p.kgen < 1) throw new RangeError("kgen starts at 1");
  if (!isId(p.id) || !isId(p.kid)) throw new RangeError("id and kid come from newId");
  const aad = wrapperAad(p.accountId, p.id, p.kind, p.kid, p.kgen);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", p.dek));
  try {
    if (raw.length !== DEK_BYTES) throw new RangeError("the DEK must be AES-256");
    const n = randomBytes(12);
    const params = { name: "AES-GCM", iv: n, additionalData: aad };
    const ct = new Uint8Array(await crypto.subtle.encrypt(params, p.kek.aes, raw));
    const kc = await commitment(p.kek, n, ct.subarray(DEK_BYTES), aad);
    return {
      id: p.id,
      kind: p.kind,
      ...(prf ? { credentialId: p.credentialId } : {}),
      kid: p.kid,
      kgen: p.kgen,
      v: 1,
      ...(prf && p.salt ? { salt: b64u(p.salt) } : {}),
      n: b64u(n),
      ct: b64u(ct),
      kc: b64u(kc),
    };
  } finally {
    raw.fill(0);
  }
}

interface ParsedWrapper {
  n: Bytes;
  ct: Bytes;
  kc: Bytes;
  aad: Bytes;
}

/** Sizes and values the client accepts; anything else is a format failure. */
function parse(w: Wrapper, accountId: string): ParsedWrapper {
  try {
    if (w.v !== 1) throw new RangeError("v");
    if (w.kind !== "prf" && w.kind !== "recovery") throw new RangeError("kind");
    if (!isId(w.id) || !isId(w.kid)) throw new RangeError("ids");
    if (w.kgen < 1) throw new RangeError("kgen");
    const n = unb64uMax(w.n, 12);
    const ct = unb64uMax(w.ct, DEK_BYTES + TAG_BYTES);
    const kc = unb64uMax(w.kc, 16);
    if (n.length !== 12 || ct.length !== DEK_BYTES + TAG_BYTES || kc.length !== 16) {
      throw new RangeError("size");
    }
    return { n, ct, kc, aad: wrapperAad(accountId, w.id, w.kind, w.kid, w.kgen) };
  } catch {
    throw new CryptoFailure("format");
  }
}

/** The 32-byte salt of a prf wrapper, for `prfKek`; anything else is a format failure. */
export function wrapperSalt(w: Wrapper): Bytes {
  if (w.kind !== "prf" || w.salt === undefined) throw new CryptoFailure("format");
  const salt = unb64uMax(w.salt, 32);
  if (salt.length !== 32) throw new CryptoFailure("format");
  return salt;
}

/**
 * Checks `kc` first, then decrypts. The DEK comes back non-extractable unless a flow
 * that adds a wrapper or replaces keys asks for `extractable`.
 */
export async function unwrapDek(
  w: Wrapper,
  kek: Kek,
  accountId: string,
  opts?: { extractable?: boolean },
): Promise<CryptoKey> {
  const { n, ct, kc, aad } = parse(w, accountId);
  const expected = await commitment(kek, n, ct.subarray(DEK_BYTES), aad);
  if (!ctEqual(expected, kc)) throw new CryptoFailure("commit");

  let raw: Bytes;
  try {
    const params = { name: "AES-GCM", iv: n, additionalData: aad };
    raw = new Uint8Array(await crypto.subtle.decrypt(params, kek.aes, ct));
  } catch {
    throw new CryptoFailure("decrypt");
  }
  try {
    const extractable = opts?.extractable ?? false;
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", extractable, [
      "encrypt",
      "decrypt",
    ]);
  } finally {
    raw.fill(0);
  }
}
