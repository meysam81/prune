// The user flows of spec 8.1 to 8.5. Every flow runs under the flow lock; a resume (start or
// a cycle that finds a `pending` record) only tries the lock, so exactly one tab runs it.
import { KEYS } from "../../board/lib/kv";
import { hasUserRecords, type BoardDoc } from "../../board/lib/model";
import { ApiError } from "../../lib/api";
import type { AltchaJob } from "../altcha/client";
import { AltchaError } from "../altcha/solve";
import { CryptoFailure, type Bytes } from "../crypto/bytes";
import { sealBoard, TooLargeError, type Envelope } from "../crypto/envelope";
import { deriveBoardKeys, type BoardKeys } from "../crypto/keys";
import { clearMarker, readMarker, writeMarker } from "../marker";
import type { Pending, StoredKeys } from "../store/types";
import { takeRemote } from "./adopt";
import { openRemote } from "./open";
import type { BoardTransport } from "./transport";
import type {
  CreateRefusal,
  EngineDeps,
  JoinResult,
  PauseReason,
  ReplaceResult,
  SyncEngine,
  SyncStatus,
  TurnOnResult,
} from "./types";

/** What the engine gives its flows. */
export interface FlowCtx {
  deps: EngineDeps;
  status(): SyncStatus;
  setStatus(s: SyncStatus): void;
  /** An explicit cycle (it runs even after a sticky pause). */
  syncNow(): Promise<void>;
  /** After a flow that turned sync on or changed its board: arm the listener and poll, then one cycle. */
  afterFlow(): Promise<void>;
  /** Marks this tab as running a flow, so cycles skip; waits for a cycle already running. */
  inFlow<T>(fn: () => Promise<T>, o?: { fromCycle?: boolean }): Promise<T>;
  /** After "another device replaced the kit", a 404 on the old board stays `replaced`. */
  markReplaced(boardId: string | null): void;
  haltTimers(): void;
}

type Flows = Pick<
  SyncEngine,
  "turnOn" | "joinWithKit" | "replaceKit" | "reupload" | "turnOff" | "deleteBoard"
> & { resume(): Promise<void> };

type Created =
  | { kind: "created" }
  | { kind: "conflict"; board: Envelope | null }
  | { kind: "refused"; refusal: CreateRefusal }
  | { kind: "offline" };
/** A create that ended without a refusal to clean up after. */
type CreateEnd = { kind: "on" } | { kind: "offline" } | CreateRefusal;

const OFFLINE_CODES = new Set(["network", "unreadable", "unavailable", "clock_skew"]);

function refusalOfAltcha(err: unknown): CreateRefusal | { kind: "offline" } {
  // Anything but an AltchaError from a job is a broken job, not something to retry forever.
  if (!(err instanceof AltchaError)) return { kind: "refused" };
  switch (err.reason) {
    case "deadline":
    case "worker":
      return { kind: "slow" };
    case "fetch": {
      const cause = err.cause;
      if (cause instanceof ApiError) {
        if (OFFLINE_CODES.has(cause.code)) return { kind: "offline" };
        if (cause.code === "rate_limited") return { kind: "rate", retryAfter: cause.retryAfter };
      }
      return { kind: "refused" };
    }
    default:
      return { kind: "refused" };
  }
}

/** The create `PUT` with its one ALTCHA renewal; maps every outcome the flows distinguish. */
async function createOnServer(
  transport: BoardTransport,
  env: Envelope,
  job: AltchaJob,
): Promise<Created> {
  let payload: string;
  try {
    payload = await job.result();
  } catch (err) {
    const r = refusalOfAltcha(err);
    return r.kind === "offline" ? r : { kind: "refused", refusal: r };
  }
  for (let renewed = false; ;) {
    try {
      const out = await transport.put({ baseVer: 0, envelope: env, altcha: payload });
      return out.kind === "ok" ? { kind: "created" } : { kind: "conflict", board: out.board };
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (OFFLINE_CODES.has(err.code)) return { kind: "offline" };
      const refuse = (refusal: CreateRefusal): Created => ({ kind: "refused", refusal });
      switch (err.code) {
        case "altcha":
          if (renewed) return refuse({ kind: "refused" });
          renewed = true;
          try {
            payload = await job.renew();
          } catch (e) {
            const r = refusalOfAltcha(e);
            return r.kind === "offline" ? r : refuse(r);
          }
          continue;
        case "full":
          return refuse({ kind: "full" });
        case "rate_limited":
          return refuse({ kind: "rate", retryAfter: err.retryAfter });
        case "unauthorized":
          return refuse({ kind: "restart" });
        case "too_large":
          return refuse({ kind: "tooLarge" });
        default:
          return refuse({ kind: "refused" });
      }
    }
  }
}

export function createFlows(ctx: FlowCtx): Flows {
  const { deps } = ctx;
  const { store, kv, port, lock, clock } = deps;

  const today = () => new Date(clock.now()).toISOString().slice(0, 10);
  const pauseFor = (reason: PauseReason) => ctx.setStatus({ kind: "paused", reason });
  /** Offline, unless the clock is what keeps us from the server. */
  const offlineStatus = () =>
    clock.disagrees() ? pauseFor("clock") : ctx.setStatus({ kind: "offline" });

  async function sealOrNull(
    doc: BoardDoc,
    keys: StoredKeys,
    ver: number,
  ): Promise<Envelope | null> {
    try {
      return await sealBoard({ doc, dek: keys.dek, boardId: keys.boardId, ver });
    } catch (err) {
      if (err instanceof TooLargeError) return null;
      throw err;
    }
  }

  async function dropNewBoard(keys: { boardId: string }): Promise<void> {
    if (readMarker(kv)?.boardId === keys.boardId) clearMarker(kv);
    await store.deleteBoard(keys.boardId);
    await store.savePending(null);
  }

  /** Takes a board that exists already (our own first attempt, or another device on this kit). */
  async function adopt(
    keys: StoredKeys,
    transport: BoardTransport,
    board: Envelope | null,
    cleanup: () => Promise<void>,
  ): Promise<CreateEnd> {
    let env = board;
    try {
      if (env === null) {
        const got = await transport.get(null);
        if (got.kind !== "ok") return { kind: "offline" };
        env = got.env;
      }
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === "unauthorized") {
        // The id exists under another key: this kit's id is taken.
        await cleanup();
        return { kind: "restart" };
      }
      return { kind: "offline" };
    }
    const taken = await takeRemote({ store, port }, keys, null, env);
    if (taken.kind === "problem") return { kind: "problem", reason: taken.reason };
    // A store that cannot take the merge now can later: keep the record and try again.
    return taken.kind === "ok" ? { kind: "on" } : { kind: "offline" };
  }

  /**
   * Creates `keys`' board from `snapshot` and records the state. A refusal runs `cleanup` first,
   * so nothing is left that retries on the next start. A board that exists already (the first
   * attempt landed, or another device made it from the same kit) is adopted. With `probe` (a
   * resume) a signed `GET` comes first and the job is only made, and a proof solved, when the
   * board does not exist.
   */
  async function runCreate(
    keys: StoredKeys,
    snapshot: BoardDoc,
    ver: number,
    makeJob: () => AltchaJob,
    cleanup: () => Promise<void>,
    probe = false,
  ): Promise<CreateEnd> {
    const env = await sealOrNull(snapshot, keys, ver);
    if (!env) {
      await cleanup();
      return { kind: "tooLarge" };
    }
    const transport = deps.transport(keys);
    if (probe) {
      try {
        const got = await transport.get(null);
        if (got.kind === "ok") return await adopt(keys, transport, got.env, cleanup);
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        if (err.code === "unauthorized") {
          await cleanup();
          return { kind: "restart" };
        }
        return { kind: "offline" };
      }
    }
    const made = await createOnServer(transport, env, makeJob());
    if (made.kind === "offline") return made;
    if (made.kind === "refused") {
      await cleanup();
      return made.refusal;
    }
    if (made.kind === "created") {
      await store.advanceState(keys.boardId, {
        maxSeenVer: ver,
        lastServerVer: ver,
        lastServerDoc: snapshot,
        lastServerNonce: env.n,
      });
      return { kind: "on" };
    }
    return adopt(keys, transport, made.board, cleanup);
  }

  const markerFor = (boardId: string) => writeMarker(kv, { v: 1, boardId, state: "on" });
  function rememberNotice(): void {
    try {
      kv.set(KEYS.noticeSeen, today());
    } catch {
      // best effort: the notice may show once more
    }
  }

  /** Common end of a turn-on create, fresh or resumed. */
  async function settleOn(end: CreateEnd): Promise<CreateEnd> {
    if (end.kind === "on") {
      await store.savePending(null);
    } else if (end.kind === "problem") {
      await store.savePending(null);
      pauseFor(end.reason);
    } else if (end.kind === "offline") {
      offlineStatus();
    } else {
      ctx.setStatus({ kind: "off" });
    }
    return end;
  }

  async function turnOn(secret: Bytes, job: AltchaJob): Promise<TurnOnResult> {
    return lock.run(async () => {
      const result = await ctx.inFlow(async () => {
        // Already on, or a record left by an earlier flow: finishing that comes first.
        if (readMarker(kv) !== null || (await store.loadPending()) !== null) {
          return { kind: "refused" } as const;
        }
        const keys = await deriveBoardKeys(secret);
        const snapshot = port.doc();
        if ((await sealOrNull(snapshot, keys, 1)) === null) return { kind: "tooLarge" } as const;
        await store.saveKeys(keys);
        await store.savePending({ kind: "create", boardId: keys.boardId });
        // The date goes in with the marker: the UI treats this device as syncing from here on.
        rememberNotice();
        markerFor(keys.boardId);
        ctx.markReplaced(null);
        ctx.setStatus({ kind: "syncing" });
        const end = await runCreate(
          keys,
          snapshot,
          1,
          () => job,
          () => dropNewBoard(keys),
        );
        return settleOn(end);
      });
      if (result.kind === "on") await ctx.afterFlow();
      return result;
    });
  }

  async function finishRotation(p: Extract<Pending, { kind: "rotation" }>): Promise<void> {
    markerFor(p.newBoardId);
    await store.deleteBoard(p.oldBoardId);
    await store.savePending(null);
    ctx.markReplaced(null);
  }

  async function dropRotation(p: Extract<Pending, { kind: "rotation" }>): Promise<void> {
    await store.deleteBoard(p.newBoardId);
    await store.savePending(null);
  }

  /**
   * Another device replaced the kit first: delete our new board and its keys. When the delete
   * cannot be done the keys and the record stay, so the next start tries again.
   */
  async function dropNew(
    p: Extract<Pending, { kind: "rotation" }>,
  ): Promise<{ kind: "replacedElsewhere" } | { kind: "offline" }> {
    const newKeys = await store.loadKeys(p.newBoardId);
    if (newKeys) {
      try {
        await deps.transport(newKeys).delete();
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        offlineStatus();
        return { kind: "offline" };
      }
    }
    await dropRotation(p);
    ctx.markReplaced(p.oldBoardId);
    pauseFor("replaced");
    return { kind: "replacedElsewhere" };
  }

  /** Deletes the old board. `first` is true when this run has not tried to delete it before. */
  async function deleteOld(
    p: Extract<Pending, { kind: "rotation" }>,
    first: boolean,
  ): Promise<{ kind: "replaced" } | { kind: "replacedElsewhere" } | { kind: "offline" }> {
    const oldKeys = await store.loadKeys(p.oldBoardId);
    let outcome: "deleted" | "notFound" = "deleted";
    if (oldKeys) {
      try {
        outcome = await deps.transport(oldKeys).delete();
      } catch (err) {
        if (err instanceof ApiError) {
          offlineStatus();
          return { kind: "offline" };
        }
        throw err;
      }
    }
    if (outcome === "notFound") {
      const marker = readMarker(kv);
      const record = await store.loadPending();
      const ours =
        record !== null && record.kind === "rotation" && record.newBoardId === p.newBoardId;
      const siblingFinished = marker?.boardId === p.newBoardId || !ours;
      if (!siblingFinished && first) {
        // Another device replaced the kit first: take our new board back down.
        const dropping = { ...p, phase: "dropping-new" } as const;
        await store.savePending(dropping);
        return dropNew(dropping);
      }
      if (siblingFinished) {
        // Our own record still there means we are finishing after a crash: do it, idempotently.
        if (ours) await finishRotation(p);
        return { kind: "replaced" };
      }
    }
    await finishRotation(p);
    return { kind: "replaced" };
  }

  async function replaceKit(secret: Bytes, job: AltchaJob): Promise<ReplaceResult> {
    return lock.run(async () => {
      // A record left by an earlier flow is finished first, never overwritten.
      if ((await store.loadPending()) !== null) return { kind: "refused" };
      await ctx.syncNow(); // best effort: the old board holds everything before it goes
      const result = await ctx.inFlow(async (): Promise<ReplaceResult> => {
        const marker = readMarker(kv);
        const oldKeys = marker ? await store.loadKeys(marker.boardId) : null;
        if (!marker || !oldKeys) return { kind: "refused" };
        const keys = await deriveBoardKeys(secret);
        if (keys.boardId === marker.boardId) return { kind: "refused" };
        const snapshot = port.doc();
        if ((await sealOrNull(snapshot, keys, 1)) === null) return { kind: "tooLarge" };
        await store.saveKeys(keys);
        const p: Extract<Pending, { kind: "rotation" }> = {
          kind: "rotation",
          oldBoardId: marker.boardId,
          newBoardId: keys.boardId,
          phase: "creating",
        };
        await store.savePending(p);
        const end = await runCreate(
          keys,
          snapshot,
          1,
          () => job,
          () => dropRotation(p),
        );
        if (end.kind === "problem") {
          await dropRotation(p);
          return end;
        }
        if (end.kind !== "on") return end;
        await store.savePending({ ...p, phase: "deleting-old" });
        const done = await deleteOld(p, true);
        if (done.kind === "replaced") deps.notify({ kind: "replaced" });
        return done.kind === "replaced" ? { kind: "replaced" } : done;
      });
      if (result.kind === "replaced") await ctx.afterFlow();
      return result;
    });
  }

  async function resumeCreate(p: Extract<Pending, { kind: "create" }>): Promise<void> {
    const keys = await store.loadKeys(p.boardId);
    if (!keys) {
      if (readMarker(kv)?.boardId === p.boardId) clearMarker(kv);
      await store.savePending(null);
      return;
    }
    if (readMarker(kv) === null) {
      rememberNotice();
      markerFor(keys.boardId);
    }
    ctx.setStatus({ kind: "syncing" });
    let job: AltchaJob | null = null;
    try {
      const end = await runCreate(
        keys,
        port.doc(),
        1,
        () => (job = deps.altcha()),
        () => dropNewBoard(keys),
        true,
      );
      await settleOn(end);
      if (end.kind !== "on" && end.kind !== "offline" && end.kind !== "problem") {
        deps.notify({ kind: "resume-refused", refusal: end });
      }
    } finally {
      (job as AltchaJob | null)?.cancel();
    }
  }

  async function resumeRotation(p: Extract<Pending, { kind: "rotation" }>): Promise<void> {
    const keys = await store.loadKeys(p.newBoardId);
    if (!keys) {
      await store.savePending(null);
      return;
    }
    ctx.setStatus({ kind: "syncing" });
    if (p.phase === "dropping-new") {
      await dropNew(p);
      return;
    }
    if (p.phase === "creating") {
      let job: AltchaJob | null = null;
      let end: CreateEnd;
      try {
        end = await runCreate(
          keys,
          port.doc(),
          1,
          () => (job = deps.altcha()),
          () => dropRotation(p),
          true,
        );
      } finally {
        (job as AltchaJob | null)?.cancel();
      }
      if (end.kind === "offline") return void offlineStatus();
      if (end.kind === "problem") {
        await dropRotation(p);
        return void pauseFor(end.reason);
      }
      if (end.kind !== "on") {
        ctx.setStatus({ kind: "off" });
        return void deps.notify({ kind: "resume-refused", refusal: end });
      }
      await store.savePending({ ...p, phase: "deleting-old" });
    }
    await deleteOld(p, p.phase === "creating");
  }

  async function resume(): Promise<void> {
    await ctx.inFlow(
      async () => {
        // Re-read under the lock: a sibling may have finished this record while we waited.
        const p = await store.loadPending();
        if (!p) return;
        if (p.kind === "create") await resumeCreate(p);
        else await resumeRotation(p);
      },
      { fromCycle: true },
    );
  }

  async function joinWithKit(
    secret: Bytes,
    o: { confirmSwitch?: () => Promise<boolean> } = {},
  ): Promise<JoinResult> {
    return lock.run(async () => {
      const result = await ctx.inFlow(async (): Promise<JoinResult> => {
        let keys: BoardKeys;
        try {
          keys = await deriveBoardKeys(secret);
        } catch (err) {
          // A typed kit whose signing seed starts with a zero byte cannot be a kit we issued.
          if (err instanceof CryptoFailure && err.reason === "format") return { kind: "notFound" };
          throw err;
        }
        const marker = readMarker(kv);
        const sameBoard = marker?.boardId === keys.boardId;
        // A stopped device (marker, no keys) that types its own kit gets its keys back.
        if (sameBoard && (await store.loadKeys(keys.boardId)) !== null) return { kind: "same" };
        let got;
        try {
          got = await deps.transport(keys).get(null);
        } catch (err) {
          if (err instanceof ApiError && err.code === "unauthorized") return { kind: "notFound" };
          // Any other API failure leaves the choice to try again later.
          if (err instanceof ApiError) return { kind: "offline" };
          throw err;
        }
        if (got.kind === "notFound") return { kind: "notFound" };
        if (got.kind !== "ok") return { kind: "offline" };
        const opened = await openRemote(got.env, keys);
        if (!opened.ok) return { kind: "problem", reason: opened.reason };
        if (marker && !sameBoard && o.confirmSwitch && !(await o.confirmSwitch()))
          return { kind: "declined" };
        await store.saveKeys(keys);
        const held = hasUserRecords(port.doc());
        const taken = await takeRemote(
          { store, port },
          keys,
          await store.loadState(keys.boardId),
          got.env,
        );
        if (taken.kind !== "ok") {
          await store.deleteBoard(keys.boardId);
          return { kind: "problem", reason: "unreadable" };
        }
        rememberNotice();
        markerFor(keys.boardId);
        if (marker && !sameBoard) await store.deleteBoard(marker.boardId);
        ctx.markReplaced(null);
        return { kind: "joined", merged: held && taken.changed };
      });
      if (result.kind === "joined") await ctx.afterFlow();
      return result;
    });
  }

  async function reupload(job: AltchaJob) {
    return lock.run(async () => {
      const result = await ctx.inFlow(async () => {
        const s = ctx.status();
        const marker = readMarker(kv);
        const keys = marker ? await store.loadKeys(marker.boardId) : null;
        if (s.kind !== "paused" || s.reason !== "gone" || !marker || !keys) {
          return { kind: "error" } as const;
        }
        const state = await store.loadState(marker.boardId);
        const end = await runCreate(
          keys,
          port.doc(),
          (state?.maxSeenVer ?? 0) + 1,
          () => job,
          async () => {},
        );
        if (end.kind === "problem") pauseFor(end.reason);
        else if (end.kind === "offline") ctx.setStatus({ kind: "paused", reason: "gone" });
        return end.kind === "on" ? ({ kind: "ok" } as const) : end;
      });
      if (result.kind === "ok") await ctx.afterFlow();
      return result;
    });
  }

  async function forgetBoard(): Promise<void> {
    // The record goes first: if a later step fails, a surviving record would put the marker back.
    await store.savePending(null);
    const marker = readMarker(kv);
    clearMarker(kv);
    if (marker) await store.deleteBoard(marker.boardId);
    ctx.haltTimers();
    ctx.markReplaced(null);
    ctx.setStatus({ kind: "off" });
  }

  const turnOff = () => lock.run(() => ctx.inFlow(forgetBoard));

  const deleteBoard = () =>
    lock.run(() =>
      ctx.inFlow(async (): Promise<"deleted" | "offline" | "error"> => {
        const marker = readMarker(kv);
        const keys = marker ? await store.loadKeys(marker.boardId) : null;
        if (!keys) return "error";
        try {
          await deps.transport(keys).delete();
        } catch (err) {
          return err instanceof ApiError && err.code !== "unauthorized" ? "offline" : "error";
        }
        await forgetBoard();
        return "deleted";
      }),
    );

  return { turnOn, joinWithKit, replaceKit, reupload, turnOff, deleteBoard, resume };
}
