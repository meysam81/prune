import { KEYS, type KV } from "../board/lib/kv";

/**
 * After an import the push is held until this time (ms since the epoch). Non-sync users
 * hit `setHold` on every import, so a full or blocked storage must never throw here.
 */
/** The 10 s Undo toast of an import plus a 2 s margin: pushes wait this long. */
export const IMPORT_HOLD_MS = 12_000;

export function holdUntil(kv: KV, now: number = Date.now()): number {
  try {
    const n = Number(kv.get(KEYS.pushHold));
    // A hold further out than any import sets (a clock that was wrong then) must not block for good.
    return Number.isFinite(n) && n > 0 && n - now <= IMPORT_HOLD_MS ? n : 0;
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
