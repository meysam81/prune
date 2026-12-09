import type { Task, Timestamp } from "./model";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole local calendar days from `from` to `to`, DST-safe (UTC arithmetic on date parts). */
function calendarDays(from: Date, to: Date): number {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / DAY_MS);
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

export function relativeDay(at: Timestamp, now: number): string {
  const d = Math.max(0, calendarDays(new Date(at), new Date(now)));
  if (d === 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  if (d < 30) return plural(Math.floor(d / 7), "week");
  if (d < 365) return plural(Math.floor(d / 30), "month");
  return plural(Math.floor(d / 365), "year");
}

/** Local Monday 00:00 of the ISO week containing `now`. */
export function isoWeekStart(now: number): number {
  const d = new Date(now);
  const sinceMonday = (d.getDay() + 6) % 7;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMonday).getTime();
}

export function localDate(now: number): string {
  const d = new Date(now);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Completed this ISO week, deleted tasks included. */
export function doneThisWeek(tasks: Iterable<Task>, now: number): number {
  const start = isoWeekStart(now);
  let n = 0;
  for (const t of tasks) if (t.completedAt !== null && Date.parse(t.completedAt) >= start) n++;
  return n;
}

/**
 * Epoch ms of the next local 00:00 (the first instant of the next local date when
 * 00:00 does not exist). Built from the date parts, never `24h - msSinceMidnight`,
 * so a 23 or 25 hour day lands on the right date.
 */
export function nextLocalMidnight(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}
