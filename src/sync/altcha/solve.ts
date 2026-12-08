// ALTCHA proof-of-work solver (PBKDF2/SHA-256). Pure: no DOM, so it runs in a
// worker and on the main thread alike.

export interface AltchaChallenge {
  parameters: {
    algorithm: string;
    nonce: string;
    salt: string;
    cost: number;
    keyLength: number;
    keyPrefix: string;
    expiresAt?: number;
    [k: string]: unknown;
  };
  signature: string;
}

// Caps against a hostile or misconfigured challenge. The server defaults are cost 5,000 and
// prefix "00"; it accepts cost 0 or 1000 to 50,000 (the server refuses anything else).
/** PBKDF2 iterations per derivation: at most the server's ceiling. */
export const MAX_COST = 50_000;
/** The server's key length, exactly. */
export const KEY_LENGTH = 32;
/** Hex characters of the required key prefix (the server default "00" is two). */
export const MAX_PREFIX_HEX = 2;
/** Hex characters of the nonce and the salt. */
export const MAX_FIELD_HEX = 64;
/** Wall clock for one solve. At cost 40,000 a laptop averages 1.8 s (p95 5 s) and a phone five times slower averages 9 s. */
export const DEADLINE_MS = 60_000;
/** About 5 times the p95 of the 256-try mean for a two-hex-character prefix. */
export const MAX_COUNTER = 4_096;

export type AltchaFailure =
  "unsupported" | "deadline" | "exhausted" | "worker" | "cancelled" | "fetch";

/** Why a solve failed; the dialog has its own sentence for `deadline`. */
export class AltchaError extends Error {
  reason: AltchaFailure;
  /** For `fetch`: the original error (an ApiError with its code and `retryAfter`). */
  constructor(reason: AltchaFailure, options?: { cause?: unknown }) {
    super(reason, options);
    this.name = "AltchaError";
    this.reason = reason;
  }
}

const REASONS: readonly string[] = [
  "unsupported",
  "deadline",
  "exhausted",
  "worker",
  "cancelled",
  "fetch",
];

/** Rebuilds an AltchaError from a reason that crossed a worker boundary. */
export function altchaErrorFrom(reason: unknown): AltchaError {
  return new AltchaError(
    typeof reason === "string" && REASONS.includes(reason) ? (reason as AltchaFailure) : "worker",
  );
}

/** Derivations between two yields to the event loop (keeps the tab and cancel responsive). */
const YIELD_EVERY = 25;

const encoder = new TextEncoder();

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new AltchaError("unsupported");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when the key's hex form starts with `hexPrefix` (a half byte counts for odd prefixes). */
export function keyMatchesPrefix(key: Uint8Array, hexPrefix: string): boolean {
  return toHex(key).startsWith(hexPrefix.toLowerCase());
}

function toBase64(text: string): string {
  let bin = "";
  for (const b of encoder.encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const isHex = (s: unknown, max: number): s is string =>
  typeof s === "string" && s.length <= max && s.length % 2 === 0 && /^[0-9a-f]*$/i.test(s);

/** Refuses anything outside the caps before any work starts. */
function validate(p: AltchaChallenge["parameters"]): void {
  const ok =
    p.algorithm === "PBKDF2/SHA-256" &&
    Number.isSafeInteger(p.cost) &&
    p.cost >= 1 &&
    p.cost <= MAX_COST &&
    p.keyLength === KEY_LENGTH &&
    typeof p.keyPrefix === "string" &&
    p.keyPrefix.length <= MAX_PREFIX_HEX &&
    /^[0-9a-f]*$/i.test(p.keyPrefix) &&
    isHex(p.nonce, MAX_FIELD_HEX) &&
    isHex(p.salt, MAX_FIELD_HEX);
  if (!ok) throw new AltchaError("unsupported");
}

/**
 * Finds the counter whose PBKDF2 key carries the challenge's prefix and returns the
 * server payload: standard padded base64 of `{ challenge, solution }`. The challenge is
 * echoed untouched because the server's HMAC covers its parameters. Resolves `null`
 * when `signal` aborts. Throws `AltchaError`: `unsupported` (outside the caps, nothing
 * started), `deadline` (60 s of wall clock), `exhausted` (4,096 counters tried).
 */
export async function solveAltcha(
  c: AltchaChallenge,
  opts: { signal?: AbortSignal; deadlineMs?: number; now?: () => number } = {},
): Promise<string | null> {
  const p = c.parameters;
  validate(p);
  const { signal } = opts;
  const now = opts.now ?? Date.now;
  const deadline = opts.deadlineMs ?? DEADLINE_MS;
  const started = now();
  const nonce = fromHex(p.nonce);
  const salt = fromHex(p.salt);
  const password = new Uint8Array(nonce.length + 4);
  password.set(nonce);
  const view = new DataView(password.buffer);

  for (let counter = 0; counter < MAX_COUNTER; counter++) {
    if (counter > 0 && counter % YIELD_EVERY === 0) await tick();
    if (signal?.aborted) return null;
    if (now() - started > deadline) throw new AltchaError("deadline");
    view.setUint32(nonce.length, counter);
    const base = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: p.cost },
      base,
      p.keyLength * 8,
    );
    const key = new Uint8Array(bits);
    if (keyMatchesPrefix(key, p.keyPrefix)) {
      if (signal?.aborted) return null;
      return toBase64(
        JSON.stringify({ challenge: c, solution: { counter, derivedKey: toHex(key) } }),
      );
    }
  }
  throw new AltchaError("exhausted");
}
