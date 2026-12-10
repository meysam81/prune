import { expect, test } from "vitest";
import { MSG } from "./messages";

test("the trash confirmation counts what it removes and leaves out a zero", () => {
  expect(MSG.confirmPurge(3, 1, false)).toEqual({
    title: "Empty the trash?",
    body: "This permanently removes 3 deleted tasks and 1 deleted project. Export first if you might want them back.",
    action: "Delete permanently",
  });
  expect(MSG.confirmPurge(1, 0, false).body).toBe(
    "This permanently removes 1 deleted task. Export first if you might want them back.",
  );
});

test("with sync on, the trash confirmation adds the other-device sentence", () => {
  expect(MSG.confirmPurge(0, 2, true).body).toBe(
    "This permanently removes 2 deleted projects. Export first if you might want them back. A task edited on another device after this comes back.",
  );
  expect(MSG.confirmPurge(0, 2, false).body).not.toContain("another device");
});

test("the project confirmation says where the tasks go and that it can be undone", () => {
  expect(MSG.confirmDeleteProject(2, "Job")).toEqual({
    title: 'Delete "Job"?',
    body: "Its 2 tasks move to Inbox. You can undo this right after.",
    action: "Delete project",
  });
  expect(MSG.confirmDeleteProject(1, "Job").body).toBe(
    "Its 1 task moves to Inbox. You can undo this right after.",
  );
  expect(MSG.confirmDeleteProject(0, "Job").body).toBe("You can undo this right after.");
});

test("the menu item and the full-storage message name the trash", () => {
  expect(MSG.emptyTrash).toBe("Empty trash…");
  expect(MSG.storageFull).toBe(
    "Storage is full, so your last change wasn't saved. Export your board, then empty the trash from the Data menu.",
  );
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
