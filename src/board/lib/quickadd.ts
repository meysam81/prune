import { LIMITS, type Priority } from "./model";

const PREFIX = /^\s*[pP]([0-5])\s+(\S.*)$/;

export interface QuickAdd {
  title: string;
  priority: Priority | null;
  viaPrefix: boolean;
}

/** The one title rule: 1..LIMITS.title characters once trimmed. */
export function titleValid(title: string): boolean {
  const n = title.trim().length;
  return n >= 1 && n <= LIMITS.title;
}

/** `null` when the title (prefix removed) breaks the title rule. */
export function parseQuickAdd(input: string, picked: Priority | null): QuickAdd | null {
  const m = PREFIX.exec(input);
  const title = (m ? m[2]! : input).trim();
  if (!titleValid(title)) return null;
  return m
    ? { title, priority: Number(m[1]) as Priority, viaPrefix: true }
    : { title, priority: picked, viaPrefix: false };
}
