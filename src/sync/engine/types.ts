// The engine's public types. `engine.ts` re-exports them: import from there.
import type { BoardDoc } from "../../board/lib/model";
import type { KV } from "../../board/lib/kv";
import type { MergeOutcome } from "../../board/stores/board";
import type { AltchaJob } from "../altcha/client";
import type { Bytes } from "../crypto/bytes";
import type { Clock } from "../clock";
import type { StoredKeys, SyncStore } from "../store/types";
import type { FlowLock } from "./lock";
import type { BoardTransport } from "./transport";

export type { MergeOutcome };

export type PauseReason =
  | "readonly"
  | "too-large"
  | "update"
  | "integrity"
  | "unreadable"
  | "gone"
  | "replaced"
  | "clock"
  | "storage-full"
  | "blocked"
  | "error";

export type SyncStatus =
  | { kind: "off" }
  | { kind: "stopped" }
  | { kind: "synced" }
  | { kind: "syncing" }
  | { kind: "offline" }
  | { kind: "paused"; reason: PauseReason };

export interface BoardPort {
  doc(): BoardDoc;
  mergeRemote(remote: BoardDoc): MergeOutcome;
  onChange(cb: () => void): () => void;
  writable(): boolean;
}

export interface EngineDeps {
  store: SyncStore;
  kv: KV;
  clock: Clock;
  port: BoardPort;
  lock: FlowLock;
  transport(keys: StoredKeys): BoardTransport;
  altcha(): AltchaJob;
  notify(n: SyncNotice): void;
  isVisible(): boolean;
  timers?: { set: typeof setTimeout; clear: typeof clearTimeout };
}

/** What the engine tells the UI to say; the UI owns every string. */
export type SyncNotice =
  { kind: "rollback" } | { kind: "replaced" } | { kind: "resume-refused"; refusal: CreateRefusal };

/** A create the server or the solver refused; nothing is left stored. */
export type CreateRefusal =
  | { kind: "restart" }
  | { kind: "full" }
  | { kind: "rate"; retryAfter: number | null }
  | { kind: "slow" }
  | { kind: "refused" }
  | { kind: "tooLarge" }
  | { kind: "problem"; reason: "integrity" | "update" | "unreadable" };
export type TurnOnResult = { kind: "on" } | { kind: "offline" } | CreateRefusal;
export type ReplaceResult =
  { kind: "replaced" } | { kind: "replacedElsewhere" } | { kind: "offline" } | CreateRefusal;
export type JoinResult =
  | { kind: "joined"; merged: boolean }
  | { kind: "same" }
  | { kind: "notFound" }
  | { kind: "declined" }
  | { kind: "problem"; reason: "integrity" | "update" | "unreadable" }
  | { kind: "offline" };

export interface SyncEngine {
  status(): SyncStatus;
  subscribe(cb: (s: SyncStatus) => void): () => void;
  start(): Promise<void>;
  stop(): void;
  syncNow(): Promise<void>;
  onStorage(key: string | null): void;
  onVisible(): void;
  onOnline(): void;
  turnOn(secret: Bytes, job: AltchaJob): Promise<TurnOnResult>;
  joinWithKit(secret: Bytes, o?: { confirmSwitch?: () => Promise<boolean> }): Promise<JoinResult>;
  replaceKit(secret: Bytes, job: AltchaJob): Promise<ReplaceResult>;
  reupload(
    job: AltchaJob,
  ): Promise<CreateRefusal | { kind: "ok" } | { kind: "offline" } | { kind: "error" }>;
  turnOff(): Promise<void>;
  deleteBoard(): Promise<"deleted" | "offline" | "error">;
}
