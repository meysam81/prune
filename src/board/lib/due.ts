import type { Task } from "./model";

/**
 * Every rule about a due date lives here. A due date is a local calendar date
 * (`YYYY-MM-DD`), never an instant: nothing in this file parses it with `Date`,
 * so it reads the same in every time zone and for years 0001 to 9999.
 */

// The words of the chip; `MSG.due` spreads this (messages.ts imports model, so due.ts cannot import it).
export const DUE_TEXT = { today: "Today", tomorrow: "Tomorrow", overdue: "Overdue" } as const;

const SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysIn = (y: number, m: number) => (m === 2 && isLeap(y) ? 29 : DAYS[m - 1]!);

function parts(v: string): [number, number, number] {
  return [Number(v.slice(0, 4)), Number(v.slice(5, 7)), Number(v.slice(8, 10))];
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** A real calendar date, year 0001 to 9999. */
export function isDueDate(v: unknown): v is string {
  if (typeof v !== "string" || !SHAPE.test(v)) return false;
  const [y, m, d] = parts(v);
  return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m);
}

/** The next calendar day; null after 9999-12-31. */
export function nextDueDate(due: string): string | null {
  const [y, m, d] = parts(due);
  if (d < daysIn(y, m)) return `${pad(y, 4)}-${pad(m, 2)}-${pad(d + 1, 2)}`;
  if (m < 12) return `${pad(y, 4)}-${pad(m + 1, 2)}-01`;
  if (y < 9999) return `${pad(y + 1, 4)}-01-01`;
  return null;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per locale and shape: building one costs far more than formatting a date. */
function formatter(locale: string | string[] | undefined, withYear: boolean): Intl.DateTimeFormat {
  const key = `${JSON.stringify(locale ?? null)}|${withYear}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      ...(withYear ? { year: "numeric" as const } : {}),
      timeZone: "UTC",
      calendar: "gregory",
      numberingSystem: "latn",
    });
    formatters.set(key, f);
  }
  return f;
}

/** "15 Dec", with the year when it is not `thisYear`. Display only: the date is built in UTC. */
export function formatShortDate(due: string, thisYear: number, locale?: string | string[]): string {
  const [y, m, d] = parts(due);
  const at = new Date(Date.UTC(2000, m - 1, d));
  at.setUTCFullYear(y); // Date.UTC maps years 0 to 99 to 19xx
  return formatter(locale, y !== thisYear).format(at);
}

export interface DueChip {
  kind: "overdue" | "today" | "tomorrow" | "date" | "done";
  text: string;
  date: string;
}

export function dueChip(
  t: Pick<Task, "due" | "status">,
  today: string,
  locale?: string | string[],
): DueChip | null {
  if (t.due === null) return null;
  const date = formatShortDate(t.due, Number(today.slice(0, 4)), locale);
  if (t.status === "done") return { kind: "done", text: date, date };
  if (t.due < today) return { kind: "overdue", text: DUE_TEXT.overdue, date };
  if (t.due === today) return { kind: "today", text: DUE_TEXT.today, date };
  if (t.due === nextDueDate(today)) return { kind: "tomorrow", text: DUE_TEXT.tomorrow, date };
  return { kind: "date", text: date, date };
}

const open = (t: Task) => t.status !== "done" && t.deletedAt === null;

/** Open tasks due today and before today, over every project. */
export function dueCounts(
  tasks: Iterable<Task>,
  today: string,
): { today: number; overdue: number } {
  const n = { today: 0, overdue: 0 };
  for (const t of tasks) {
    if (t.due === null || !open(t)) continue;
    if (t.due === today) n.today++;
    else if (t.due < today) n.overdue++;
  }
  return n;
}

/** Dated, not done, not deleted; by date then id, so the export is stable. */
export function datedOpenTasks(tasks: Iterable<Task>): (Task & { due: string })[] {
  const out: (Task & { due: string })[] = [];
  for (const t of tasks) if (t.due !== null && open(t)) out.push(t as Task & { due: string });
  return out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.id < b.id ? -1 : 1));
}

export type DueInput = { kind: "set"; due: string } | { kind: "ignore" };

/**
 * The first year the date FIELD takes. A browser reports a half-typed year as a complete date
 * ("1" typed in the year segment is 0001-12-20), so a year below 1000 is treated like any other
 * half-typed value. The data rule is unchanged: the schema, an import and sync accept 0001 to 9999.
 */
export const FIELD_MIN_YEAR = 1000;

/** An empty or half-typed field is never a command: only the Clear button clears. */
export function readDueInput(value: string): DueInput {
  const ok = isDueDate(value) && Number(value.slice(0, 4)) >= FIELD_MIN_YEAR;
  return ok ? { kind: "set", due: value } : { kind: "ignore" };
}
