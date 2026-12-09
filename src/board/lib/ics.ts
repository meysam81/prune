import { nextDueDate } from "./due";
import type { Task } from "./model";

/** An iCalendar (RFC 5545) writer for dated tasks: pure, one all-day event per task. */

export const PRODID = "-//prune.day//due dates//EN";

const MAX_OCTETS = 75;

// C0 controls except tab (and the line breaks, already gone), and DEL: not writable in TEXT.
const CONTROLS = new RegExp(String.raw`[\u0000-\u0008\u000B-\u001F\u007F]`, "g");

/**
 * TEXT escaping (3.3.11): backslash, semicolon, comma; every line break becomes a literal
 * `\n`; other control characters (tab excepted) cannot be written and are dropped.
 */
export function escapeText(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\n|\r/g, "\\n")
    .replace(CONTROLS, "");
}

/** UTF-8 length of one code point. */
function octets(cp: number): number {
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/**
 * Content lines are folded at 75 octets (3.1): each physical line holds at most 75 octets, the
 * continuation's leading space included, and a UTF-8 sequence is never split.
 */
export function foldLine(line: string): string {
  const out: string[] = [];
  let cur = "";
  let used = 0;
  for (const ch of line) {
    const n = octets(ch.codePointAt(0)!);
    // A continuation line starts with one space, which counts.
    const limit = out.length === 0 ? MAX_OCTETS : MAX_OCTETS - 1;
    if (used + n > limit) {
      out.push(cur);
      cur = "";
      used = 0;
    }
    cur += ch;
    used += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

/** `2026-12-01T09:00:00.000Z` as `20261201T090000Z`, by slicing: no Date. */
function stamp(t: string): string {
  return `${t.slice(0, 4)}${t.slice(5, 7)}${t.slice(8, 10)}T${t.slice(11, 13)}${t.slice(14, 16)}${t.slice(17, 19)}Z`;
}

const day = (due: string) => due.replaceAll("-", "");

/**
 * Every line ends in CRLF, the last included. A task due 9999-12-31 has no DTEND: the next day is
 * not a four-digit DATE, and a DATE event without DTEND lasts one day (3.6.1).
 */
export function buildIcs(tasks: readonly (Task & { due: string })[]): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:${PRODID}`];
  for (const t of tasks) {
    const end = nextDueDate(t.due);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${t.id}@prune`,
      `DTSTAMP:${stamp(t.updatedAt)}`,
      `DTSTART;VALUE=DATE:${day(t.due)}`,
      ...(end === null ? [] : [`DTEND;VALUE=DATE:${day(end)}`]),
      `SUMMARY:${escapeText(t.title)}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map((l) => `${foldLine(l)}\r\n`).join("");
}
