// The Recovery Kit code (spec 6.1): 16 random bytes as 26 Crockford characters
// (128 bits and 2 zero pad bits), then 2 check characters, in four groups of seven:
// XXXXXXX-XXXXXXX-XXXXXXX-XXXXXXX.
//
// The check characters are the first 10 bits of SHA-256("prune/v1/kit-check" ||
// secret). Fixed forever once a kit is printed. SHA-256 comes from WebCrypto only,
// which is async, so formatting and parsing are async too.
import { concat, crockford, randomBytes, uncrockford, utf8, type Bytes } from "./bytes";

export type KitParse =
  { ok: true; secret: Bytes } | { ok: false; reason: "length" | "chars" | "check" };

const SECRET_BYTES = 16;
const DATA_CHARS = 26;
const CODE_CHARS = 28;
const GROUP = 7;
const CODE_ALPHABET = /^[0-9A-HJKMNP-TV-Z]*$/;
const CHECK_PREFIX = utf8("prune/v1/kit-check");

export function newKitSecret(): Bytes {
  return randomBytes(SECRET_BYTES);
}

async function checkChars(secret: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", concat(CHECK_PREFIX, secret));
  return crockford(new Uint8Array(digest, 0, 2)).slice(0, 2);
}

export async function formatKit(secret: Uint8Array): Promise<string> {
  if (secret.length !== SECRET_BYTES) throw new RangeError("a kit secret is 16 bytes");
  const code = crockford(secret) + (await checkChars(secret));
  return [0, 1, 2, 3].map((g) => code.slice(g * GROUP, (g + 1) * GROUP)).join("-");
}

/**
 * Spec 6.1 exactly: ASCII letters to upper case, spaces, tabs, line breaks and dashes
 * dropped, I and L read as 1, O as 0. Any other character stays, for parseKit to refuse.
 */
export function normaliseKit(text: string): string {
  return text
    .replace(/[ \t\r\n-]/g, "")
    .replace(/[a-z]/g, (c) => c.toUpperCase())
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

export async function parseKit(text: string): Promise<KitParse> {
  const code = normaliseKit(text);
  if (!CODE_ALPHABET.test(code)) return { ok: false, reason: "chars" };
  if (code.length !== CODE_CHARS) return { ok: false, reason: "length" };
  // null when a pad bit is set: a typo in the last data character.
  const secret = uncrockford(code.slice(0, DATA_CHARS));
  if (!secret || (await checkChars(secret)) !== code.slice(DATA_CHARS)) {
    return { ok: false, reason: "check" };
  }
  return { ok: true, secret };
}

/** Group `n` (1 to 4) of a code, from any spelling parseKit accepts. */
export function kitGroup(code: string, n: 1 | 2 | 3 | 4): string {
  return normaliseKit(code).slice((n - 1) * GROUP, n * GROUP);
}

export async function isKitCode(text: string): Promise<boolean> {
  return (await parseKit(text)).ok;
}
