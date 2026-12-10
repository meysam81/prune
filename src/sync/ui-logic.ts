// Pure helpers of the sync UI: no Vue, no network, no storage.
import { kitGroup, normaliseKit } from "./crypto/kit";
import type { CreateRefusal, PauseReason, SyncNotice, SyncStatus } from "./engine/engine";
import { SYNC_MSG } from "./messages";

/**
 * Other browsers that put "Safari" in their user agent. Chromium browsers (Edge, Opera,
 * Samsung Internet) all say "Chrome"; the iOS ones each have their own token.
 */
const NOT_SAFARI = /Chrome|CriOS|FxiOS|EdgiOS|OPiOS|Android/;

/**
 * Safari in a tab, on macOS or iOS. A Home Screen app (`standalone`) has its own storage and
 * is not the browser whose 7-day rule the notice is about.
 */
export function isSafariBrowser(ua: string, standalone: boolean): boolean {
  return !standalone && /Safari\//.test(ua) && !NOT_SAFARI.test(ua);
}

/** The typed text equals group 3 of the kit, in any spelling the kit grammar accepts. */
export function thirdGroupMatches(code: string, typed: string): boolean {
  const want = kitGroup(code, 3);
  return want !== "" && want === normaliseKit(typed);
}

/** A whole third group was typed and it is not the right one (a part of it is not an error yet). */
export function thirdGroupWrong(code: string, typed: string): boolean {
  return normaliseKit(typed).length >= kitGroup(code, 3).length && !thirdGroupMatches(code, typed);
}

export function pauseText(reason: PauseReason): string {
  return SYNC_MSG.pause[reason];
}

export function statusLabel(s: SyncStatus): string {
  switch (s.kind) {
    case "synced":
      return SYNC_MSG.status.synced;
    case "syncing":
      return SYNC_MSG.status.syncing;
    case "offline":
      return SYNC_MSG.status.offline;
    case "stopped":
      return SYNC_MSG.status.stopped;
    case "paused":
      return SYNC_MSG.status.paused + pauseText(s.reason);
    case "off":
      return "";
  }
}

/**
 * What a screen reader is told about the status: a pause, offline and stopped, and the return
 * to Synced from one of them. The routine Syncing and Synced flicker of an edit is not said.
 * `recovering` is true from an announced problem until Synced has been said.
 */
export function announcement(
  s: SyncStatus,
  recovering: boolean,
): { text: string; recovering: boolean } {
  const say = (recovering: boolean) => ({
    text: `${SYNC_MSG.status.label}: ${statusLabel(s)}`,
    recovering,
  });
  switch (s.kind) {
    case "paused":
    case "offline":
    case "stopped":
      return say(true);
    case "synced":
      return recovering ? say(false) : { text: "", recovering: false };
    case "syncing":
      return { text: "", recovering };
    case "off":
      return { text: "", recovering: false };
  }
}

export function refusalText(r: CreateRefusal): string {
  switch (r.kind) {
    case "restart":
      return SYNC_MSG.out.restart;
    case "full":
      return SYNC_MSG.out.full;
    case "rate":
      return SYNC_MSG.out.rate;
    case "slow":
      return SYNC_MSG.out.slow;
    case "refused":
      return SYNC_MSG.out.refused;
    case "tooLarge":
      return SYNC_MSG.pause["too-large"];
    case "problem":
      return pauseText(r.reason);
  }
}

/** The toast for something the engine reports on its own. */
export function noticeText(n: SyncNotice): string {
  switch (n.kind) {
    case "rollback":
      return SYNC_MSG.out.rollback;
    case "replaced":
      return SYNC_MSG.out.replaced;
    case "resume-refused":
      // A resumed create that lost its code has no kit on screen to replace: send the user back.
      return n.refusal.kind === "restart" ? SYNC_MSG.out.resumeRefused : refusalText(n.refusal);
  }
}

/** What `parseKit` said about a typed kit. */
export function joinErrorText(reason: "length" | "chars" | "check"): string {
  return SYNC_MSG.join[reason];
}

export type DialogView = "intro" | "kit" | "join" | "switch" | "manage" | "gone" | "rotation-kit";

/** The view the dialog opens on for a status. */
export function viewForStatus(s: SyncStatus): "intro" | "join" | "manage" | "gone" {
  switch (s.kind) {
    case "off":
      return "intro";
    case "stopped":
      return "join";
    case "paused":
      if (s.reason === "gone") return "gone";
      return s.reason === "replaced" ? "join" : "manage";
    default:
      return "manage";
  }
}
