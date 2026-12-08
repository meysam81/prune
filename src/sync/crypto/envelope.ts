// The board envelope (spec 6.3, index 4.3): UTF-8 JSON, padded to a power of
// two (4 KiB to 2 MiB), AES-256-GCM under the DEK with a fresh 12-byte nonce.
import type { BoardDoc } from "../../board/lib/model";
import {
  CryptoFailure,
  b64u,
  isId,
  nulJoined,
  randomBytes,
  u32be,
  u64be,
  unb64uMax,
  utf8,
  type Bytes,
} from "./bytes";

/** Wire shape of index 4.3; binary fields are base64url. */
export interface Envelope {
  v: 1;
  kid: string;
  kgen: number;
  ver: number;
  n: string;
  ct: string;
}

export const MIN_PADDED = 4096;
export const MAX_PADDED = 2 * 1024 * 1024;
const TAG_BYTES = 16;

/** The board does not fit the 2 MiB cap (bytes of UTF-8, not characters). */
export class TooLargeError extends Error {
  constructor() {
    super("board too large to sync");
    this.name = "TooLargeError";
  }
}

/** ISO/IEC 7816-4: 0x80, then zeros up to the next power of two (at least 4 KiB). */
export function padPlain(plain: Uint8Array): Bytes {
  if (plain.length + 1 > MAX_PADDED) throw new TooLargeError();
  let size = MIN_PADDED;
  while (size < plain.length + 1) size *= 2;
  const out = new Uint8Array(size);
  out.set(plain);
  out[plain.length] = 0x80;
  return out;
}

/** Throws `CryptoFailure("format")` when the padding is not 0x80 then zeros. */
export function unpadPlain(p: Uint8Array): Uint8Array {
  let i = p.length - 1;
  while (i >= 0 && p[i] === 0) i--;
  if (i < 0 || p[i] !== 0x80) throw new CryptoFailure("format");
  return p.subarray(0, i);
}

export function boardAad(accountId: string, ver: number, kid: string, kgen: number): Bytes {
  return nulJoined("prune/v1/board", accountId, u64be(ver), kid, u32be(kgen));
}

export async function sealBoard(p: {
  doc: BoardDoc;
  dek: CryptoKey;
  accountId: string;
  ver: number;
  kid: string;
  kgen: number;
}): Promise<Envelope> {
  if (p.ver < 1 || p.kgen < 1) throw new RangeError("ver and kgen start at 1");
  if (!isId(p.kid)) throw new RangeError("kid comes from newId");
  const aad = boardAad(p.accountId, p.ver, p.kid, p.kgen);
  const plain = padPlain(utf8(JSON.stringify(p.doc)));
  const n = randomBytes(12);
  const params = { name: "AES-GCM", iv: n, additionalData: aad };
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, p.dek, plain));
  return { v: 1, kid: p.kid, kgen: p.kgen, ver: p.ver, n: b64u(n), ct: b64u(ct) };
}

/**
 * Decrypts with the envelope's own `ver`, `kid` and `kgen` in the AAD. Returns the
 * parsed JSON, unvalidated: the caller checks it is a board. Throws `CryptoFailure`:
 * `format` for a malformed envelope or plaintext, `decrypt` for an AAD or tag failure.
 */
export async function openBoard(
  env: Envelope,
  dek: CryptoKey,
  accountId: string,
): Promise<unknown> {
  let n: Bytes, ct: Bytes, aad: Bytes;
  try {
    if (env.v !== 1 || !isId(env.kid) || env.ver < 1 || env.kgen < 1) {
      throw new RangeError("fields");
    }
    n = unb64uMax(env.n, 12);
    ct = unb64uMax(env.ct, MAX_PADDED + TAG_BYTES);
    if (n.length !== 12 || ct.length < TAG_BYTES) {
      throw new RangeError("size");
    }
    aad = boardAad(accountId, env.ver, env.kid, env.kgen);
  } catch {
    throw new CryptoFailure("format");
  }

  let padded: Bytes;
  try {
    const params = { name: "AES-GCM", iv: n, additionalData: aad };
    padded = new Uint8Array(await crypto.subtle.decrypt(params, dek, ct));
  } catch {
    throw new CryptoFailure("decrypt");
  }
  const plain = unpadPlain(padded);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
  } catch {
    throw new CryptoFailure("format");
  }
}
