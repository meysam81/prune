// Test-only helpers: never import from app code.
import { CryptoFailure } from "./wrapper";

/** `n` bytes counting up from `start`: `seq(4, 0xa0)` is `a0 a1 a2 a3`. */
export function seq(n: number, start = 0): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);
}

/** True when two AES-GCM keys hold the same bytes; works for non-extractable keys. */
export async function sameKey(a: CryptoKey, b: CryptoKey): Promise<boolean> {
  const params = { name: "AES-GCM", iv: new Uint8Array(12) };
  const probe = new TextEncoder().encode("probe");
  const x = new Uint8Array(await crypto.subtle.encrypt(params, a, probe));
  const y = new Uint8Array(await crypto.subtle.encrypt(params, b, probe));
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** Deterministic byte source (mulberry32): the same seed always gives the same bytes. */
export function seeded(seed: number): (n: number) => Uint8Array<ArrayBuffer> {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return (n) => Uint8Array.from({ length: n }, () => next() & 0xff);
}

/** A copy of `b` with byte `i` flipped. */
export function flipped(b: Uint8Array, i: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(b);
  out[i] ^= 0x01;
  return out;
}

/** The reason of the CryptoFailure that `run` throws or rejects with; anything else throws. */
export async function failure(run: Promise<unknown> | (() => unknown)): Promise<string> {
  const err = await Promise.resolve()
    .then(() => (typeof run === "function" ? run() : run))
    .then(
      () => null,
      (e: unknown) => e,
    );
  if (!(err instanceof CryptoFailure))
    throw new Error(`expected a CryptoFailure, got ${String(err)}`);
  return err.reason;
}
