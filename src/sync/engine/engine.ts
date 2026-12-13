import { canonicalDoc, mergeSync } from "../../board/lib/merge-sync";
import { KEYS } from "../../board/lib/kv";
import { ApiError } from "../../lib/api";
import { sealBoard, TooLargeError, type Envelope } from "../crypto/envelope";
import { holdUntil } from "../hold";
import { readMarker } from "../marker";
import type { BoardState, StoredKeys } from "../store/types";
import { takeRemote } from "./adopt";
import type { BoardTransport } from "./transport";
import { createFlows } from "./flows";
import type { EngineDeps, PauseReason, SyncEngine, SyncStatus } from "./types";

export type * from "./types";

const DEBOUNCE_MS = 2_000;
/**
 * How often a visible tab asks for news: a change made on another device shows within seconds,
 * without a reload. Each poll is one conditional GET, answered 304 when nothing changed.
 */
export const POLL_MS = 5_000;
/**
 * A tab that is not in sync keeps the old pace: a pause that still polls (a board too large to
 * seal, a full disk, an error) and a turn-on that could not finish (which solves a proof of work
 * on every try) are not tried twelve times as often.
 */
export const SLOW_POLL_MS = 60_000;
const RETRY_AGAIN_MS = 2_000;
/** A tab that could not take the flow lock tries again this often (one attempt per second). */
const LOCK_RETRY_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
const BASE_BACKOFF_MS = 5_000;
const MAX_RETRY_AFTER_MS = 300_000;
const MAX_CONFLICTS = 5;

/** Pauses that stop the poll; they clear on `start()` or a user action. */
const STICKY: readonly PauseReason[] = [
  "gone",
  "integrity",
  "unreadable",
  "update",
  "replaced",
  "clock",
];

/** Thrown inside a cycle once the status says why it ended. */
class Halt extends Error {}

export function createEngine(deps: EngineDeps): SyncEngine {
  const { store, kv, clock, port, lock } = deps;
  // Arrow wrappers: a browser's setTimeout throws when it is called with another `this`.
  const timers = deps.timers ?? {
    set: ((fn, ms) => setTimeout(fn, ms)) as typeof setTimeout,
    clear: ((id) => clearTimeout(id)) as typeof clearTimeout,
  };

  let status: SyncStatus = { kind: "off" };
  const subscribers = new Set<(s: SyncStatus) => void>();
  let inflight: Promise<void> | null = null;
  let again = false;
  /** The call that set `again` was a user's `syncNow()`: it bypasses a server wait. */
  let againByUser = false;
  let started = false;
  let unwatch: (() => void) | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let next: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let rollbackTold = false;
  /** Flows running in this tab; the periodic cycle skips while it is above zero. */
  let flowDepth = 0;
  /** The board that another device replaced (this tab's own replace lost): its 404 is `replaced`. */
  let replacedBoard: string | null = null;
  /** Set when the server asked us to wait (429, 503): automatic triggers keep to it. */
  let notBefore = 0;

  function setStatus(s: SyncStatus): void {
    if (
      status.kind === s.kind &&
      (s.kind !== "paused" || (status as typeof s).reason === s.reason)
    ) {
      return;
    }
    status = s;
    for (const cb of subscribers) cb(s);
  }

  function pause(reason: PauseReason): never {
    setStatus({ kind: "paused", reason });
    throw new Halt();
  }

  function clearTimer(t: ReturnType<typeof setTimeout> | null): null {
    if (t !== null) timers.clear(t);
    return null;
  }

  // Every delay is bounded (poll 5 s or 60 s, debounce 2 s, race retry 2 s, lock retry 1 s, backoff 60 s, Retry-After
  // and not-before 300 s, hold 12 s), so none can reach a browser's 2^31 - 1 ms timer limit.
  function schedule(ms: number): void {
    next = clearTimer(next);
    next = timers.set(() => {
      next = null;
      autoSync();
    }, ms);
  }

  function armPoll(): void {
    if (!started || !deps.isVisible() || next !== null) return;
    if (status.kind === "off" || status.kind === "stopped") return;
    if (status.kind === "paused" && STICKY.includes(status.reason)) return;
    schedule(status.kind === "synced" ? POLL_MS : SLOW_POLL_MS);
  }

  function backoff(): number {
    failures++;
    return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (failures - 1));
  }

  /** The pull and push of one cycle; every ending other than success throws `Halt`. */
  async function sync(keys: StoredKeys, transport: BoardTransport): Promise<void> {
    let state: BoardState | null = await store.loadState(keys.boardId);
    let rollback = false;

    /** Another tab turned sync off or moved it to another board: leave this board alone. */
    function stillActive(): void {
      if (readMarker(kv)?.boardId !== keys.boardId) throw new Halt();
    }

    async function take(env: Envelope): Promise<"ok" | "reload"> {
      stillActive();
      const t = await takeRemote({ store, port }, keys, state, env);
      if (t.kind === "problem") {
        if (t.reason === "update") {
          await store.advanceState(keys.boardId, {
            maxSeenVer: Math.max(state?.maxSeenVer ?? 0, env.ver),
            lastServerVer: state?.lastServerVer ?? 0,
            lastServerDoc: state?.lastServerDoc ?? null,
            lastServerNonce: state?.lastServerNonce ?? null,
          });
        }
        return pause(t.reason);
      }
      if (t.kind === "refused") {
        if (t.reason === "reload") return "reload";
        return pause(
          t.reason === "full" ? "storage-full" : t.reason === "invalid" ? "error" : t.reason,
        );
      }
      state = t.state;
      if (t.rollback) {
        rollback = true;
        if (!rollbackTold) {
          rollbackTold = true;
          deps.notify({ kind: "rollback" });
        }
      }
      return "ok";
    }

    function endForRace(): never {
      setStatus({ kind: "syncing" });
      schedule(RETRY_AGAIN_MS);
      throw new Halt();
    }

    // Pull.
    // The validator names the stored document by ver and nonce, so a server restore that
    // reuses a version number still gets a 200.
    // An older record has no nonce: pull without a validator rather than send "5.undefined".
    const nonce = state?.lastServerNonce;
    let ifNoneMatch = state?.lastServerDoc && nonce ? { ver: state.lastServerVer, n: nonce } : null;
    for (let attempt = 0; ; attempt++) {
      const out = await transport.get(ifNoneMatch);
      if (out.kind === "notFound") pause(replacedBoard === keys.boardId ? "replaced" : "gone");
      if (out.kind === "notModified" && state?.lastServerDoc) break;
      if (out.kind === "notModified") {
        ifNoneMatch = null;
        continue;
      }
      if ((await take(out.env)) === "ok") break;
      if (attempt > 0) endForRace();
      ifNoneMatch = null;
    }

    // Push, until the server holds everything this device has.
    let force = rollback;
    for (let conflicts = 0; ;) {
      const hold = holdUntil(kv);
      if (hold > Date.now()) {
        setStatus({ kind: "syncing" });
        schedule(hold - Date.now() + 50);
        throw new Halt();
      }
      const last = state!.lastServerDoc!;
      const snapshot = port.doc();
      stillActive(); // right before the PUT, after everything that took time
      if (!force && canonicalDoc(mergeSync(snapshot, last)) === canonicalDoc(last)) return;
      force = false;
      setStatus({ kind: "syncing" });
      const ver = Math.max(state!.maxSeenVer, state!.lastServerVer) + 1;
      let envelope: Envelope;
      try {
        envelope = await sealBoard({ doc: snapshot, dek: keys.dek, boardId: keys.boardId, ver });
      } catch (err) {
        if (err instanceof TooLargeError) return pause("too-large");
        throw err;
      }
      let put;
      try {
        put = await transport.put({ baseVer: state!.lastServerVer, envelope });
      } catch (err) {
        if (err instanceof ApiError && (err.code === "invalid" || err.code === "not_found")) {
          const check = await transport.get(null);
          return pause(
            check.kind === "notFound"
              ? replacedBoard === keys.boardId
                ? "replaced"
                : "gone"
              : "error",
          );
        }
        throw err;
      }
      if (put.kind === "ok") {
        stillActive();
        state = await store.advanceState(keys.boardId, {
          maxSeenVer: Math.max(state!.maxSeenVer, ver),
          lastServerVer: ver,
          lastServerDoc: snapshot,
          lastServerNonce: envelope.n,
        });
        return;
      }
      if (++conflicts > MAX_CONFLICTS) endForRace();
      // Plan 03: an update conflict always carries the current board. One without it is a
      // contract breach, not something to recover from silently.
      if (put.board === null) pause("error");
      if ((await take(put.board)) === "reload") endForRace();
    }
  }

  function fail(err: unknown): void {
    if (err instanceof Halt) return;
    if (!(err instanceof ApiError)) {
      setStatus({ kind: "paused", reason: "error" });
      return;
    }
    const retryAfter = err.retryAfter === null ? 0 : err.retryAfter * 1000;
    const wait = (): number => {
      const ms = Math.min(MAX_RETRY_AFTER_MS, Math.max(backoff(), retryAfter));
      schedule(ms);
      return ms;
    };
    switch (err.code) {
      case "rate_limited":
      case "unavailable":
        setStatus({ kind: "syncing" });
        notBefore = Date.now() + wait();
        return;
      case "network":
      case "unreadable":
        setStatus({ kind: "offline" });
        wait();
        return;
      case "clock_skew":
        if (clock.disagrees()) setStatus({ kind: "paused", reason: "clock" });
        else {
          setStatus({ kind: "offline" });
          wait();
        }
        return;
      case "too_large":
        setStatus({ kind: "paused", reason: "too-large" });
        return;
      default:
        setStatus({ kind: "paused", reason: "error" });
    }
  }

  async function oneCycle(auto: boolean): Promise<void> {
    if (flowDepth > 0) return;
    try {
      let pending: Awaited<ReturnType<typeof store.loadPending>>;
      try {
        pending = await store.loadPending();
      } catch (err) {
        // A device that never turned sync on has nothing to resume and nothing to show.
        if (readMarker(kv) === null) {
          setStatus({ kind: "off" });
          return;
        }
        throw err;
      }
      if (pending) {
        setStatus({ kind: "syncing" });
        const ran = await lock.tryRun(() => flows.resume());
        if (!ran.ran) {
          // Another tab's flow holds the lock and nothing else will wake this tab when it ends.
          if (started) schedule(LOCK_RETRY_MS);
          return;
        }
        if (await store.loadPending()) return;
      }
      const marker = readMarker(kv);
      if (!marker) {
        setStatus({ kind: "off" });
        return;
      }
      const keys = await store.loadKeys(marker.boardId);
      if (!keys) {
        setStatus({ kind: "stopped" });
        return;
      }
      if (!port.writable()) {
        setStatus({ kind: "paused", reason: "readonly" });
        return;
      }
      if (auto && clock.disagrees()) {
        setStatus({ kind: "paused", reason: "clock" });
        return;
      }
      next = clearTimer(next);
      // A quiet poll that finds nothing new stays "Synced"; a push shows "Syncing" (see `sync`).
      if (status.kind !== "synced") setStatus({ kind: "syncing" });
      await sync(keys, deps.transport(keys));
      failures = 0;
      notBefore = 0;
      setStatus({ kind: "synced" });
    } catch (err) {
      fail(err);
    }
  }

  function runCycle(auto: boolean): Promise<void> {
    if (inflight) {
      again = true;
      if (!auto) againByUser = true;
      return inflight;
    }
    inflight = (async () => {
      do {
        again = false;
        againByUser = false;
        await oneCycle(auto);
        // A trigger that arrived mid-cycle runs one more cycle, unless the server just asked
        // for a wait and the trigger was not the user's.
      } while (again && (againByUser || notBefore <= Date.now()));
      again = false;
      armPoll();
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  /** What the user or `start()` asks for: runs even after a sticky pause. */
  const syncNow = () => runCycle(false);

  /** Timers, events and local changes: a sticky pause stays until the user acts. */
  function autoSync(): void {
    if (status.kind === "paused" && STICKY.includes(status.reason)) return;
    let wait = notBefore - Date.now();
    // A wait is never longer than MAX_RETRY_AFTER_MS, so more left than that means the clock
    // jumped back: forget it rather than stall for days.
    if (wait > MAX_RETRY_AFTER_MS) wait = notBefore = 0;
    if (wait > 0) {
      schedule(wait);
      return;
    }
    void runCycle(true);
  }

  function scheduleDebounced(): void {
    debounce = clearTimer(debounce);
    debounce = timers.set(() => {
      debounce = null;
      autoSync();
    }, DEBOUNCE_MS);
  }

  function reread(): void {
    if (readMarker(kv) === null) {
      next = clearTimer(next);
      debounce = clearTimer(debounce);
      setStatus({ kind: "off" });
    } else void start();
  }

  /** Arms the change listener and the poll; safe to call again. */
  function arm(): void {
    started = true;
    unwatch ??= port.onChange(scheduleDebounced);
  }

  async function start(): Promise<void> {
    arm();
    await syncNow();
  }

  /** A flow that turned sync on or moved it to another board: arm, then one cycle. */
  function afterFlow(): Promise<void> {
    arm();
    return syncNow();
  }

  async function inFlow<T>(fn: () => Promise<T>, o: { fromCycle?: boolean } = {}): Promise<T> {
    flowDepth++;
    try {
      // A cycle already running would write state after the flow changed the board it syncs.
      if (!o.fromCycle && inflight) await inflight;
      return await fn();
    } finally {
      flowDepth--;
    }
  }

  const flows = createFlows({
    deps,
    status: () => status,
    setStatus,
    syncNow,
    afterFlow,
    inFlow,
    markReplaced: (boardId) => void (replacedBoard = boardId),
    haltTimers() {
      next = clearTimer(next);
      debounce = clearTimer(debounce);
    },
  });

  return {
    status: () => status,
    subscribe(cb) {
      subscribers.add(cb);
      return () => void subscribers.delete(cb);
    },
    start,
    stop() {
      started = false;
      unwatch?.();
      unwatch = null;
      next = clearTimer(next);
      debounce = clearTimer(debounce);
      setStatus({ kind: "off" });
    },
    syncNow,
    onStorage(key) {
      if (key === KEYS.board) scheduleDebounced();
      else if (key === KEYS.sync || key === null) reread();
      else if (key === KEYS.pushHold) autoSync();
    },
    onVisible: autoSync,
    onOnline: autoSync,
    turnOn: flows.turnOn,
    joinWithKit: flows.joinWithKit,
    replaceKit: flows.replaceKit,
    reupload: flows.reupload,
    turnOff: flows.turnOff,
    deleteBoard: flows.deleteBoard,
  };
}
