import { KEYS, type KV } from "../board/lib/kv";

/**
 * After an import the push is held until this time (ms since the epoch). Non-sync users
 * hit `setHold` on every import, so a full or blocked storage must never throw here.
 */
export function holdUntil(kv: KV): number {
  try {
    const n = Number(kv.get(KEYS.pushHold));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function setHold(kv: KV, untilMs: number): void {
  try {
    kv.set(KEYS.pushHold, String(untilMs));
  } catch {
    // quota or SecurityError: the hold is best effort
  }
}

export function clearHold(kv: KV): void {
  try {
    kv.remove(KEYS.pushHold);
  } catch {
    // best effort
  }
}
