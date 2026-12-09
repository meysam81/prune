import { expect, test } from "vitest";
import { iso } from "./model";
import { doneThisWeek, isoWeekStart, localDate, relativeDay } from "./time";
import { DAY, HOUR, makeTask } from "./test-fixtures";
import { withTz } from "./test-tz";

const NOW = new Date(2026, 11, 7, 12, 0).getTime();
const daysAgo = (d: number) => iso(new Date(2026, 11, 7 - d, 12, 0).getTime());

test.each([
  [0, "today"],
  [1, "yesterday"],
  [3, "3 days ago"],
  [6, "6 days ago"],
  [7, "1 week ago"],
  [14, "2 weeks ago"],
  [29, "4 weeks ago"],
  [30, "1 month ago"],
  [60, "2 months ago"],
  [364, "12 months ago"],
  [365, "1 year ago"],
  [400, "1 year ago"],
  [800, "2 years ago"],
])("relativeDay %i days", (d, text) => {
  expect(relativeDay(daysAgo(d), NOW)).toBe(text);
});

test("relativeDay: a future time counts as today", () => {
  expect(relativeDay(iso(NOW + 2 * HOUR), NOW)).toBe("today");
});

test("relativeDay: counts calendar days across the DST change", () => {
  const created = iso(new Date(2026, 9, 24, 23, 30).getTime());
  const now = new Date(2026, 9, 25, 23, 30).getTime();
  expect(now - Date.parse(created)).toBeGreaterThan(DAY);
  expect(relativeDay(created, now)).toBe("yesterday");
});

test("relativeDay: late evening to early morning is yesterday", () => {
  const created = iso(new Date(2026, 11, 6, 23, 59).getTime());
  expect(relativeDay(created, new Date(2026, 11, 7, 0, 1).getTime())).toBe("yesterday");
});

test("isoWeekStart is the local Monday 00:00", () => {
  expect(isoWeekStart(Date.parse("2026-10-28T12:00:00+02:00"))).toBe(
    Date.parse("2026-10-26T00:00:00+02:00"),
  );
});

test("isoWeekStart: Sunday belongs to the week that began six days earlier", () => {
  expect(isoWeekStart(Date.parse("2026-11-01T23:30:00+02:00"))).toBe(
    Date.parse("2026-10-26T00:00:00+02:00"),
  );
});

test("isoWeekStart: Monday midnight is its own week start", () => {
  const monday = Date.parse("2026-12-07T00:00:00+02:00");
  expect(isoWeekStart(monday)).toBe(monday);
});

test("localDate is YYYY-MM-DD in local time", () => {
  expect(localDate(Date.parse("2026-12-07T00:30:00+02:00"))).toBe("2026-12-07");
  expect(localDate(Date.parse("2026-01-05T23:59:00+02:00"))).toBe("2026-01-05");
});

test("doneThisWeek counts a deleted task completed Monday, skips the Sunday before", () => {
  const now = Date.parse("2026-10-28T12:00:00+02:00");
  const monday = makeTask({
    completedAt: iso(Date.parse("2026-10-26T00:00:00+02:00")),
    deletedAt: iso(now),
  });
  const sunday = makeTask({ completedAt: iso(Date.parse("2026-10-25T23:59:00+02:00")) });
  const open = makeTask();
  expect(doneThisWeek([monday, sunday, open], now)).toBe(1);
});

test.each([
  ["America/Los_Angeles", "2026-12-14"],
  ["Europe/Tallinn", "2026-12-15"],
  ["Pacific/Auckland", "2026-12-15"],
])("localDate of 2026-12-15T07:30Z in %s is %s", (zone, want) => {
  expect(withTz(zone, () => localDate(Date.parse("2026-12-15T07:30:00Z")))).toBe(want);
});
