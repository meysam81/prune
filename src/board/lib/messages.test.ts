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
  const { summary: _s, overdueSince: _o, ...words } = MSG.due;
  expect(words).toEqual({
    today: "Today",
    tomorrow: "Tomorrow",
    overdue: "Overdue",
    field: "Due date",
    clear: "Clear",
    clearLabel: "Clear due date",
    srPrefix: "Due ",
    dismiss: "Dismiss",
    exportDue: "Export due dates (.ics)",
    remindMe: "Remind me",
    stopRemind: "Stop desktop reminders",
    remindOn: "Desktop reminders are on.",
    remindBlocked:
      "Notifications are blocked for this site. Allow them in your browser's site settings, then try again.",
    remindUnsupported:
      "This browser can't show desktop reminders. prune still reminds you in the page.",
  });
  expect(MSG.due.overdueSince("14 Dec")).toBe(", due 14 Dec");
});

test.each([
  [3, 0, "3 tasks due today"],
  [1, 0, "1 task due today"],
  [3, 2, "3 tasks due today, 2 overdue"],
  [1, 1, "1 task due today, 1 overdue"],
  [0, 2, "2 tasks overdue"],
  [0, 1, "1 task overdue"],
])("the reminder text for %i today and %i overdue is %s", (today, overdue, text) => {
  expect(MSG.due.summary(today, overdue)).toBe(text);
});
