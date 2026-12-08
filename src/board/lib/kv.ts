import { iso } from "./model";

export interface KV {
  get(k: string): string | null;
  set(k: string, v: string): void;
  remove(k: string): void;
  keys(): string[];
}

export const KEYS = {
  board: "prune:board",
  prefs: "prune:prefs",
  probe: "prune:probe",
  sync: "prune:sync",
  pushHold: "prune:pushHoldUntil",
  noticeSeen: "prune:noticeSeen",
} as const;

export const DAMAGED_PREFIX = `${KEYS.board}:damaged:`;

export function damagedKey(now: number): string {
  return DAMAGED_PREFIX + iso(now);
}

export function backupKey(v: number): string {
  return `${KEYS.board}:backup:v${v}`;
}

/** Oldest first: ISO timestamps sort as text. */
export function listDamaged(kv: KV): string[] {
  return kv
    .keys()
    .filter((k) => k.startsWith(DAMAGED_PREFIX))
    .sort();
}

export function browserKV(s: Storage): KV {
  return {
    get: (k) => s.getItem(k),
    set: (k, v) => s.setItem(k, v),
    remove: (k) => s.removeItem(k),
    keys: () =>
      Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => k !== null),
  };
}
