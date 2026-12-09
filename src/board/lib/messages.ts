import { DUE_TEXT } from "./due";

export const MSG = {
  allProjects: "All projects",
  inbox: "Inbox",
  titleInvalid: "Enter a title (up to 200 characters).",
  nameEmpty: "Enter a name.",
  nameTooLong: "Use 60 characters or fewer.",
  nameTaken: "You already have a project with this name.",
  saveFailed: "That change couldn't be saved.",
  // DRAFT COPY: the owner reviews this wording.
  conflict:
    "Your change collided with an edit from another tab, so it wasn't saved. Please try again.",
  storageFull:
    "Storage is full, so your last change wasn't saved. Export your board, then remove deleted tasks permanently from the Data menu.",
  blocked: "This browser isn't letting prune save. Allow site data for this site, then reload.",
  newer: "This board was saved by a newer version of prune. Reload the page to update.",
  copyFailed:
    "prune couldn't keep a safety copy of your board, so editing is off. Download your data before you clear anything.",
  damaged:
    "Part of your saved board couldn't be read. prune kept everything it could and set the unreadable part aside. Download it before you delete it.",
  importInvalid: "This file isn't a valid prune export.",
  importTooBig: "This file is over 32 MB, so it isn't a prune export.",
  imported: (added: number, updated: number) => `Imported: ${added} added, ${updated} updated.`,
  taskDeleted: "Task deleted.",
  projectDeleted: "Project deleted. Its tasks moved to Inbox.",
  deletedElsewhere: "This task was deleted in another tab.",
  confirmDeleteProject: (n: number, name: string) =>
    `Move ${n} ${n === 1 ? "task" : "tasks"} to Inbox and delete ${name}?`,
  confirmPurge: (tasks: number, projects: number, syncOn: boolean) =>
    `This removes ${tasks} deleted ${tasks === 1 ? "task" : "tasks"} and ${projects} deleted ${projects === 1 ? "project" : "projects"} for good. Export first if you might want them.${syncOn ? " A task edited on another device after this comes back." : ""}`,
  safariHelp:
    "Safari can clear this board if you don't visit for 7 days, so export regularly. On iPhone and iPad, a Home Screen app has its own storage: export here, then import in the Home Screen app.",
  exportReminder: (days: number | null) =>
    days === null ? "Not exported yet" : `Last export ${days} ${days === 1 ? "day" : "days"} ago`,
  due: {
    ...DUE_TEXT,
    field: "Due date",
    clear: "Clear",
    clearLabel: "Clear due date",
    srPrefix: "Due ",
    overdueSince: (date: string) => `, due ${date}`,
    summary: (today: number, overdue: number) => {
      const due = `${today} ${today === 1 ? "task" : "tasks"} due today`;
      const late = `${overdue} ${overdue === 1 ? "task" : "tasks"} overdue`;
      if (today > 0 && overdue > 0) return `${due}, ${overdue} overdue`;
      return today > 0 ? due : late;
    },
    dismiss: "Dismiss",
    exportDue: "Export due dates (.ics)",
    remindMe: "Remind me",
    stopRemind: "Stop desktop reminders",
    remindOn: "Desktop reminders are on.",
    remindBlocked:
      "Notifications are blocked for this site. Allow them in your browser's site settings, then try again.",
    remindUnsupported:
      "This browser can't show desktop reminders. prune still reminds you in the page.",
  },
  empty: {
    todo: "Nothing here. Add a task above.",
    doing: "Drag a task here when you start it.",
    done: "Finished tasks land here.",
  },
} as const;
