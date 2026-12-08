// The board envelope (spec 5): UTF-8 JSON, padded to a power of two (4 KiB to 512 KiB),
// AES-256-GCM under the board key with a fresh 12-byte nonce.
import type { BoardDoc } from "../../board/lib/model";
import {
  CryptoFailure,
  b64u,
  isId,
  nulJoined,
  randomBytes,
  u64be,
  unb64uMax,
  utf8,
  type Bytes,
} from "./bytes";

/** Wire shape of spec 5; binary fields are base64url without padding. */
export interface Envelope {
  v: 1;
  ver: number;
  n: string;
  ct: string;
}

export const MIN_PADDED = 4096;
export const MAX_PADDED = 512 * 1024;
const TAG_BYTES = 16;

/** The board does not fit the 512 KiB cap (bytes of UTF-8, not characters). */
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

export function boardAad(boardId: string, ver: number): Bytes {
  return nulJoined("prune/v1/board", boardId, u64be(ver));
}

export async function sealBoard(p: {
  doc: BoardDoc;
  dek: CryptoKey;
  boardId: string;
  ver: number;
}): Promise<Envelope> {
  if (!Number.isSafeInteger(p.ver) || p.ver < 1) throw new RangeError("ver is an integer from 1");
  if (!isId(p.boardId)) throw new RangeError("not a board id");
  const aad = boardAad(p.boardId, p.ver);
  const plain = padPlain(utf8(JSON.stringify(p.doc)));
  const n = randomBytes(12);
  const params = { name: "AES-GCM", iv: n, additionalData: aad };
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, p.dek, plain));
  return { v: 1, ver: p.ver, n: b64u(n), ct: b64u(ct) };
}

const isPaddedSize = (n: number) => n >= MIN_PADDED && n <= MAX_PADDED && (n & (n - 1)) === 0;

/**
 * Decrypts with the envelope's own `ver` in the AAD. `env` is server input and is not
 * trusted: unknown fields are ignored, anything else off is `CryptoFailure("format")`.
 * Returns the parsed JSON, unvalidated: the caller checks it is a board. `decrypt` is an
 * AAD or tag failure.
 */
export async function openBoard(env: unknown, dek: CryptoKey, boardId: string): Promise<unknown> {
  let n: Bytes, ct: Bytes, aad: Bytes;
  try {
    const e = env as Partial<Envelope> | null;
    if (typeof e !== "object" || e === null || e.v !== 1) throw new RangeError("v");
    const ver = e.ver;
    if (typeof ver !== "number" || !Number.isSafeInteger(ver) || ver < 1) {
      throw new RangeError("ver");
    }
    if (typeof e.n !== "string" || typeof e.ct !== "string") throw new RangeError("fields");
    n = unb64uMax(e.n, 12);
    ct = unb64uMax(e.ct, MAX_PADDED + TAG_BYTES);
    if (n.length !== 12 || ct.length < TAG_BYTES) throw new RangeError("size");
    aad = boardAad(boardId, ver);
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
  if (!isPaddedSize(padded.length)) throw new CryptoFailure("format");
  const plain = unpadPlain(padded);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
  } catch {
    throw new CryptoFailure("format");
  }
}
