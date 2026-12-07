import { LIMITS, type Priority } from "./model";

const PREFIX = /^\s*[pP]([0-5])\s+(\S.*)$/;

export interface QuickAdd {
  title: string;
  priority: Priority | null;
  viaPrefix: boolean;
}

/** `null` when the trimmed title (prefix removed) is not 1..LIMITS.title characters. */
export function parseQuickAdd(input: string, picked: Priority | null): QuickAdd | null {
  const m = PREFIX.exec(input);
  const title = (m ? m[2]! : input).trim();
  if (title.length < 1 || title.length > LIMITS.title) return null;
  return m
    ? { title, priority: Number(m[1]) as Priority, viaPrefix: true }
    : { title, priority: picked, viaPrefix: false };
}
