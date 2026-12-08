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

/** Derivations between two yields to the event loop (keeps the tab and cancel responsive). */
const YIELD_EVERY = 25;

const encoder = new TextEncoder();

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error("altcha: bad hex");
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

/**
 * Finds the counter whose PBKDF2 key carries the challenge's prefix and returns the
 * server payload: standard padded base64 of `{ challenge, solution }`. The challenge is
 * echoed untouched because the server's HMAC covers its parameters. Resolves `null`
 * when `signal` aborts; throws `unsupported` for any other algorithm.
 */
export async function solveAltcha(
  c: AltchaChallenge,
  opts: { signal?: AbortSignal } = {},
): Promise<string | null> {
  const p = c.parameters;
  if (p.algorithm !== "PBKDF2/SHA-256") throw new Error("unsupported");
  // ponytail: cost and keyLength are not bounded here; the server sets the ceiling.
  if (!/^[0-9a-f]*$/i.test(p.keyPrefix) || p.keyPrefix.length > p.keyLength * 2) {
    throw new Error("unsupported");
  }
  const { signal } = opts;
  const nonce = fromHex(p.nonce);
  const salt = fromHex(p.salt);
  const password = new Uint8Array(nonce.length + 4);
  password.set(nonce);
  const view = new DataView(password.buffer);

  for (let counter = 0; ; counter++) {
    if (counter > 0 && counter % YIELD_EVERY === 0) await tick();
    if (signal?.aborted) return null;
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
}
