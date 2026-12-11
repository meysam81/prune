export const SAY = {
  noKit:
    "prune-mcp has no Recovery Kit. Set PRUNE_KIT or PRUNE_KIT_FILE in this server's configuration.",
  twoKits: "Set PRUNE_KIT or PRUNE_KIT_FILE, not both.",
  kitFile: "prune-mcp could not read the file PRUNE_KIT_FILE names.",
  badKit: "That is not a valid Recovery Kit. Check it for typos.",
  badApi:
    "PRUNE_API_URL must be an https origin, or http://localhost or http://127.0.0.1 with any port.",
  runtime: "prune-mcp needs Node 22 or newer.",
  noBoard:
    "No synced board answers to this Recovery Kit. Turn on sync in prune first, or check the kit.",
  offline: "The sync server could not be reached or gave no usable answer. Nothing was changed.",
  busy: "The sync server asked to wait. Nothing was changed; try again in a minute.",
  gone: "The synced board no longer exists: it was deleted, or its Recovery Kit was replaced on another device. Give this server the new kit.",
  update: "This board was saved by a newer version of prune. Update prune-mcp.",
  integrity: "The synced board failed its integrity check. Nothing was read or changed.",
  unreadable: "The synced board could not be read. Nothing was changed.",
  clock:
    "This machine's clock and the sync server disagree by more than a day. Fix the clock; nothing was changed.",
  tooLarge:
    "The board is too large to sync. Empty the trash from prune's Data menu, or shorten long notes.",
  noTask: "No task has that id.",
  noProject: "No project has that id.",
  taskDeleted: "That task is in the trash. Restore it before changing it.",
  inboxFixed: "The Inbox cannot be renamed or deleted.",
  nothingToChange: "Name at least one field to change.",
  fault: "prune-mcp hit an unexpected problem. Nothing was changed.",
} as const;
export type Code = keyof typeof SAY;

export const HELD_REASON = {
  offline: "offline",
  busy: "server busy",
  tooLarge: "board too large",
  clock: "clock",
  error: "error",
} as const;
export type HeldReason = keyof typeof HELD_REASON;

export const heldNote = (r: HeldReason): string =>
  `Applied here but not yet on the sync server (${HELD_REASON[r]}). prune-mcp retries while it runs and loses the change if it stops first. Do not repeat this change.`;

export const RACED_NOTE =
  "Another device changed the board at the same moment, and its change may have replaced this one. Read it again.";

/** A refusal a tool reports with one fixed sentence. Thrown only before a change is applied. */
export class ToolError extends Error {
  constructor(
    readonly code: Code,
    /** A sentence from elsewhere in the app (a project name fault); `code` is then `fault`. */
    readonly sentence: string = SAY[code],
  ) {
    super(code);
    this.name = "ToolError";
  }
}
