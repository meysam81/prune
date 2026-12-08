import { KEYS, type KV } from "../board/lib/kv";
import { isId } from "./crypto/bytes";

/** "This browser syncs board `boardId`", kept in localStorage (the key store is async). */
export interface Marker {
  v: 1;
  boardId: string;
  state: "on";
}

export function readMarker(kv: KV): Marker | null {
  let raw: unknown;
  try {
    const text = kv.get(KEYS.sync);
    raw = text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Partial<Marker>;
  if (m.v !== 1 || m.state !== "on" || typeof m.boardId !== "string" || !isId(m.boardId)) {
    return null;
  }
  return { v: 1, boardId: m.boardId, state: "on" };
}

export function writeMarker(kv: KV, m: Marker): void {
  kv.set(KEYS.sync, JSON.stringify(m));
}

export function clearMarker(kv: KV): void {
  kv.remove(KEYS.sync);
}
