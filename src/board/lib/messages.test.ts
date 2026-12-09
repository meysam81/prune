import { expect, test } from "vitest";
import { MSG } from "./messages";

test("the purge confirm says task and project in the singular and the plural", () => {
  expect(MSG.confirmPurge(1, 1, false)).toBe(
    "This removes 1 deleted task and 1 deleted project for good. Export first if you might want them.",
  );
  expect(MSG.confirmPurge(2, 0, false)).toBe(
    "This removes 2 deleted tasks and 0 deleted projects for good. Export first if you might want them.",
  );
});

test("with sync on, the purge confirm adds the other-device sentence", () => {
  const sentence = " A task edited on another device after this comes back.";
  expect(MSG.confirmPurge(1, 1, true)).toBe(MSG.confirmPurge(1, 1, false) + sentence);
  expect(MSG.confirmPurge(2, 0, true)).toBe(MSG.confirmPurge(2, 0, false) + sentence);
});

test("the due strings", () => {
  expect(MSG.due.srPrefix).toBe("Due ");
  expect(MSG.due.overdueSince("14 Dec")).toBe(", due 14 Dec");
  expect({ ...MSG.due, srPrefix: undefined, overdueSince: undefined }).toEqual({
    today: "Today",
    tomorrow: "Tomorrow",
    overdue: "Overdue",
    field: "Due date",
    clear: "Clear",
    clearLabel: "Clear due date",
    srPrefix: undefined,
    overdueSince: undefined,
  });
});
