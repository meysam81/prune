// Byte helpers for the sync crypto. Typed as Uint8Array<ArrayBuffer> so every
// result is a BufferSource that crypto.subtle accepts without casts.
import { decodeBase64url, encodeBase64url } from "../../lib/webauthn";

export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

export function utf8(s: string): Bytes {
  return encoder.encode(s);
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function u32be(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError("u32 out of range");
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

export function u64be(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("u64 out of safe range");
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setUint32(0, Math.floor(n / 2 ** 32));
  view.setUint32(4, n % 2 ** 32);
  return out;
}

/**
 * Parts joined with 0x00, strings as UTF-8: the AAD and signed-message layout. A string
 * with a NUL or a lone surrogate (which UTF-8 would turn into U+FFFD) throws, so two
 * different field lists never give the same bytes.
 */
export function nulJoined(...parts: (string | Uint8Array)[]): Bytes {
  const out: Uint8Array[] = [];
  parts.forEach((p, i) => {
    if (i > 0) out.push(new Uint8Array(1));
    if (typeof p === "string" && (p.includes("\0") || !p.isWellFormed())) {
      throw new RangeError("NUL or lone surrogate inside a field");
    }
    out.push(typeof p === "string" ? utf8(p) : p);
  });
  return concat(...out);
}

export function b64u(b: Uint8Array): string {
  return encodeBase64url(b);
}

/** Throws on input that is not base64. */
export function unb64u(s: string): Bytes {
  return new Uint8Array(decodeBase64url(s));
}

export type CryptoFailureReason = "commit" | "decrypt" | "format";

/** Ciphertext or a server-supplied field that the client refuses. */
export class CryptoFailure extends Error {
  readonly reason: CryptoFailureReason;
  constructor(reason: CryptoFailureReason) {
    super(`crypto failure: ${reason}`);
    this.name = "CryptoFailure";
    this.reason = reason;
  }
}

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/**
 * Decodes a server-supplied base64url field of at most `maxBytes` bytes. The length
 * is checked before decoding, so an oversized field costs nothing; anything that is
 * not unpadded base64url within the cap is `CryptoFailure("format")`.
 */
export function unb64uMax(s: string, maxBytes: number): Bytes {
  const ok =
    typeof s === "string" && s.length <= Math.ceil((maxBytes * 4) / 3) && BASE64URL.test(s);
  if (!ok) throw new CryptoFailure("format");
  try {
    return unb64u(s);
  } catch {
    throw new CryptoFailure("format");
  }
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function fromHex(s: string): Bytes {
  if (s.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(s)) throw new RangeError("not hex");
  return Uint8Array.from({ length: s.length / 2 }, (_, i) =>
    parseInt(s.slice(2 * i, 2 * i + 2), 16),
  );
}

export function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Compares in time that depends only on the lengths. */
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Crockford base32, most significant bit first; zero bits pad the last character. */
export function crockford(b: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of b) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

/**
 * Strict inverse of `crockford`: the canonical upper-case alphabet only (callers
 * normalise first), pad bits zero, and no character beyond the last byte.
 */
export function uncrockford(s: string): Bytes | null {
  const out = new Uint8Array(Math.floor((s.length * 5) / 8));
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >> bits) & 0xff;
    }
    acc &= (1 << bits) - 1;
  }
  return bits < 5 && acc === 0 ? out : null;
}

/** 16 random bytes in Crockford base32 (26 characters): `kid` and wrapper ids. */
export function newId(): string {
  return crockford(randomBytes(16));
}

/** True exactly for what newId makes: 26 Crockford characters with zero pad bits. */
export function isId(s: string): boolean {
  return typeof s === "string" && s.length === 26 && uncrockford(s) !== null;
}
