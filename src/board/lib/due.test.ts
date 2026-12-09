import { describe, expect, test } from "vitest";
import {
  DUE_TEXT,
  datedOpenTasks,
  dueChip,
  dueCounts,
  formatShortDate,
  isDueDate,
  nextDueDate,
  readDueInput,
} from "./due";
import { localDate, nextLocalMidnight } from "./time";
import { withTz } from "./test-tz";
import { makeTask } from "./test-fixtures";

const dated = (due: string | null, over: Record<string, unknown> = {}) =>
  ({ ...makeTask(), due, ...over }) as ReturnType<typeof makeTask> & { due: string | null };

describe("isDueDate", () => {
  test.each(["2026-12-15", "0001-01-01", "9999-12-31", "2024-02-29", "2000-02-29"])(
    "%s is a date",
    (v) => expect(isDueDate(v)).toBe(true),
  );
  test.each([
    "0000-01-01",
    "2023-02-29",
    "2100-02-29",
    "1900-02-29",
    "2026-13-01",
    "2026-00-10",
    "2026-12-32",
    "2026-12-00",
    "275760-09-13",
    "+275760-09-13",
    "2026-1-5",
    "2026-12-15T00:00",
    " 2026-12-15",
    "2026-12-15 ",
    "2026-12-15\n",
    "",
    null,
    "20261215",
    "２０２６-12-15",
  ])("%j is not", (v) => expect(isDueDate(v)).toBe(false));
});

describe("nextDueDate", () => {
  test.each([
    ["2026-12-31", "2027-01-01"],
    ["2026-04-30", "2026-05-01"],
    ["2024-02-28", "2024-02-29"],
    ["2024-02-29", "2024-03-01"],
    ["2100-02-28", "2100-03-01"],
    ["2000-02-28", "2000-02-29"],
    ["0001-01-01", "0001-01-02"],
    ["0001-12-31", "0002-01-01"],
    ["9998-12-31", "9999-01-01"],
    ["2026-11-30", "2026-12-01"],
    ["2026-10-31", "2026-11-01"],
    ["2026-01-31", "2026-02-01"],
    ["9999-12-31", null],
  ])("%s -> %s", (a, b) => expect(nextDueDate(a)).toBe(b));
});

describe("formatShortDate", () => {
  test("year only when it is not this year", () => {
    expect(formatShortDate("2026-12-15", 2026, "en-GB")).toBe("15 Dec");
    expect(formatShortDate("2026-12-15", 2027, "en-GB")).toBe("15 Dec 2026");
  });
  test("year 1 is not 1901, and a Buddhist locale still shows the Gregorian year", () => {
    const s = formatShortDate("0001-01-01", 2026, "en-GB");
    expect(s).toContain("1 Jan");
    expect(s).not.toContain("1901");
    const th = formatShortDate("2026-12-15", 2027, "th-TH");
    expect(th).toContain("2026");
    expect(th).not.toContain("2569");
  });
  test.each(["Europe/Tallinn", "America/Los_Angeles", "Pacific/Auckland"])(
    "identical in %s",
    (zone) => {
      const run = () => [
        formatShortDate("2026-12-15", 2026, "en-GB"),
        formatShortDate("2026-12-15", 2027, "en-GB"),
        formatShortDate("0001-01-01", 2026, "en-GB"),
      ];
      expect(withTz(zone, run)).toEqual(withTz("UTC", run));
    },
  );
});

describe("dueChip", () => {
  const T = "2026-12-15";
  const chip = (due: string | null, status: "todo" | "doing" | "done" = "todo", today = T) =>
    dueChip({ due, status }, today, "en-GB");
  test("kinds", () => {
    expect(chip("2026-12-15")).toMatchObject({ kind: "today", text: "Today" });
    expect(chip("2026-12-15", "doing")).toMatchObject({ kind: "today" });
    expect(chip("2026-12-16")).toMatchObject({ kind: "tomorrow", text: "Tomorrow" });
    expect(chip("2026-12-14")).toEqual({ kind: "overdue", text: "Overdue", date: "14 Dec" });
    expect(chip("2026-12-20")).toMatchObject({ kind: "date", text: "20 Dec" });
    expect(chip("2027-01-02")).toMatchObject({ kind: "date", text: "2 Jan 2027" });
    expect(chip(null)).toBeNull();
  });
  test.each(["2026-12-14", "2026-12-15", "2026-12-16"])(
    "a done task due %s is only a date",
    (d) => {
      expect(chip(d, "done")).toMatchObject({
        kind: "done",
        text: formatShortDate(d, 2026, "en-GB"),
      });
    },
  );
  test("the last day of the calendar does not throw", () => {
    expect(chip("9999-12-31", "todo", "9999-12-31")).toMatchObject({ kind: "today" });
  });
  test("the texts", () => {
    expect(DUE_TEXT).toEqual({ today: "Today", tomorrow: "Tomorrow", overdue: "Overdue" });
  });
});

describe("dueCounts and datedOpenTasks", () => {
  const T = "2026-12-15";
  test("counts open tasks of every project, split at today", () => {
    const tasks = [
      dated("2026-12-15"),
      dated("2026-12-15", { status: "doing" }),
      dated("2026-12-15", { status: "done" }),
      dated("2026-12-15", { deletedAt: "2026-12-01T09:00:00.000Z" }),
      dated("2026-12-14"),
      dated("2026-01-01", { projectId: "gone" }),
      dated("2026-12-16"),
      dated(null),
    ];
    expect(dueCounts(tasks, T)).toEqual({ today: 2, overdue: 2 });
  });
  test("datedOpenTasks drops done, deleted, undated and sorts by date then id", () => {
    const a = dated("2026-12-20", { id: "b" });
    const b = dated("2026-12-20", { id: "a" });
    const c = dated("2026-01-02", { id: "z" });
    const out = datedOpenTasks([
      a,
      b,
      c,
      dated("2026-12-01", { status: "done" }),
      dated("2026-12-01", { deletedAt: "2026-12-01T09:00:00.000Z" }),
      dated(null),
    ]);
    expect(out.map((t) => t.id)).toEqual(["z", "a", "b"]);
  });
});

describe("readDueInput", () => {
  test("only a complete real date sets", () => {
    expect(readDueInput("2026-12-15")).toEqual({ kind: "set", due: "2026-12-15" });
    for (const v of ["", "275760-09-13", "0000-01-01", "2026-02-30"])
      expect(readDueInput(v)).toEqual({ kind: "ignore" });
  });

  test("a year below 1000 is a half-typed year to the field, 1000 and up is a date", () => {
    // "1", "20" and "202" typed in the year segment are reported as 0001, 0020 and 0202.
    for (const v of ["0001-12-20", "0020-12-20", "0202-12-20", "0999-12-31"])
      expect(readDueInput(v)).toEqual({ kind: "ignore" });
    for (const v of ["1000-01-01", "2027-12-20", "9999-12-31"])
      expect(readDueInput(v)).toEqual({ kind: "set", due: v });
    // the data rule is not the field's: such a date is still a valid date
    expect(isDueDate("0001-12-20")).toBe(true);
  });
});

const at = (y: number, m: number, d: number, h: number, mi: number, s = 0, ms = 0) =>
  new Date(y, m - 1, d, h, mi, s, ms).getTime();

describe("nextLocalMidnight", () => {
  const H = 3_600_000;
  test.each([
    ["America/Los_Angeles", [2026, 3, 8, 0, 30], 22.5 * H],
    ["America/Los_Angeles", [2026, 11, 1, 0, 30], 24.5 * H],
    ["Europe/Tallinn", [2026, 3, 29, 0, 30], 22.5 * H],
    ["Europe/Tallinn", [2026, 10, 25, 0, 30], 24.5 * H],
  ] as const)("%s %j is %d ms away", (zone, from, delta) => {
    withTz(zone, () => {
      const start = at(...(from as unknown as [number, number, number, number, number]));
      expect(nextLocalMidnight(start) - start).toBe(delta);
    });
  });
  test.each([
    ["America/Los_Angeles", [2026, 3, 8, 0, 30, 0, 0]],
    ["America/Los_Angeles", [2026, 11, 1, 0, 30, 0, 0]],
    ["Europe/Tallinn", [2026, 3, 29, 0, 30, 0, 0]],
    ["Europe/Tallinn", [2026, 10, 25, 0, 30, 0, 0]],
    ["Pacific/Auckland", [2026, 12, 14, 23, 59, 59, 500]],
    ["America/Havana", [2026, 3, 7, 23, 0, 0, 0]],
  ] as const)("%s %j lands on the next local date", (zone, from) => {
    withTz(zone, () => {
      const x = at(
        ...(from as unknown as [number, number, number, number, number, number, number]),
      );
      expect(localDate(nextLocalMidnight(x))).toBe(nextDueDate(localDate(x)));
    });
  });
});

describe("withTz", () => {
  test("canary: the switch is live", () => {
    withTz("America/Los_Angeles", () =>
      expect(new Date(Date.UTC(2026, 5, 1)).getTimezoneOffset()).toBe(420),
    );
  });
  test("a zone that is not honoured throws", () => {
    expect(() => withTz("Not/AZone", () => 1)).toThrow();
  });
});
