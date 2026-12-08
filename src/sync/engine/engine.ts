import { canonicalDoc, mergeSync } from "../../board/lib/merge-sync";
import { KEYS } from "../../board/lib/kv";
import { ApiError } from "../../lib/api";
import { sealBoard, TooLargeError, type Envelope } from "../crypto/envelope";
import { holdUntil } from "../hold";
import { readMarker } from "../marker";
import type { BoardState, StoredKeys } from "../store/types";
import { takeRemote } from "./adopt";
import type { BoardTransport } from "./transport";
import type { EngineDeps, PauseReason, SyncEngine, SyncStatus } from "./types";

export type * from "./types";

const DEBOUNCE_MS = 2_000;
const POLL_MS = 60_000;
const RETRY_AGAIN_MS = 2_000;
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
  let started = false;
  let unwatch: (() => void) | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let next: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let rollbackTold = false;
  /** Flows running in this tab; the periodic cycle skips while it is above zero. */
  let flowDepth = 0;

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

  function schedule(ms: number): void {
    next = clearTimer(next);
    next = timers.set(() => {
      next = null;
      void syncNow();
    }, ms);
  }

  function armPoll(): void {
    if (!started || !deps.isVisible() || next !== null) return;
    if (status.kind === "off" || status.kind === "stopped") return;
    if (status.kind === "paused" && STICKY.includes(status.reason)) return;
    schedule(POLL_MS);
  }

  function backoff(): number {
    failures++;
    return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (failures - 1));
  }

  async function resume(): Promise<void> {
    // The flows of Task 4 finish a create or a rotation that a closed tab left behind.
  }

  /** The pull and push of one cycle; every ending other than success throws `Halt`. */
  async function sync(keys: StoredKeys, transport: BoardTransport): Promise<void> {
    let state: BoardState | null = await store.loadState(keys.boardId);
    let rollback = false;

    async function take(env: Envelope): Promise<"ok" | "reload"> {
      const t = await takeRemote({ store, port }, keys, state, env);
      if (t.kind === "problem") {
        if (t.reason === "update") {
          await store.advanceState(keys.boardId, {
            maxSeenVer: Math.max(state?.maxSeenVer ?? 0, env.ver),
            lastServerVer: state?.lastServerVer ?? 0,
            lastServerDoc: state?.lastServerDoc ?? null,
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
    let ifNoneMatch = state?.lastServerDoc ? state.lastServerVer : null;
    for (let attempt = 0; ; attempt++) {
      const out = await transport.get(ifNoneMatch);
      if (out.kind === "notFound") pause("gone");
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
        if (err instanceof ApiError && err.code === "invalid") {
          const check = await transport.get(null);
          return pause(check.kind === "notFound" ? "gone" : "error");
        }
        throw err;
      }
      if (put.kind === "ok") {
        state = await store.advanceState(keys.boardId, {
          maxSeenVer: Math.max(state!.maxSeenVer, ver),
          lastServerVer: ver,
          lastServerDoc: snapshot,
        });
        return;
      }
      if (++conflicts > MAX_CONFLICTS) endForRace();
      let env = put.board;
      if (env === null) {
        const fetched = await transport.get(null);
        if (fetched.kind === "notFound") pause("gone");
        if (fetched.kind !== "ok") continue;
        env = fetched.env;
      }
      if ((await take(env)) === "reload") endForRace();
    }
  }

  function fail(err: unknown): void {
    if (err instanceof Halt) return;
    if (!(err instanceof ApiError)) {
      setStatus({ kind: "paused", reason: "error" });
      return;
    }
    const retryAfter = err.retryAfter === null ? 0 : err.retryAfter * 1000;
    const wait = () => schedule(Math.min(MAX_RETRY_AFTER_MS, Math.max(backoff(), retryAfter)));
    switch (err.code) {
      case "rate_limited":
      case "unavailable":
        setStatus({ kind: "syncing" });
        wait();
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

  async function oneCycle(): Promise<void> {
    if (flowDepth > 0) return;
    try {
      const pending = await store.loadPending();
      if (pending) {
        setStatus({ kind: "syncing" });
        const ran = await lock.tryRun(resume);
        if (!ran.ran || (await store.loadPending())) return;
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
      next = clearTimer(next);
      // A quiet poll that finds nothing new stays "Synced"; a push shows "Syncing" (see `sync`).
      if (status.kind !== "synced") setStatus({ kind: "syncing" });
      await sync(keys, deps.transport(keys));
      failures = 0;
      setStatus({ kind: "synced" });
    } catch (err) {
      fail(err);
    }
  }

  function syncNow(): Promise<void> {
    if (inflight) {
      again = true;
      return inflight;
    }
    inflight = (async () => {
      do {
        again = false;
        await oneCycle();
      } while (again);
      armPoll();
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  function scheduleDebounced(): void {
    debounce = clearTimer(debounce);
    debounce = timers.set(() => {
      debounce = null;
      void syncNow();
    }, DEBOUNCE_MS);
  }

  function reread(): void {
    if (readMarker(kv) === null) {
      next = clearTimer(next);
      debounce = clearTimer(debounce);
      setStatus({ kind: "off" });
    } else void start();
  }

  async function start(): Promise<void> {
    started = true;
    unwatch ??= port.onChange(scheduleDebounced);
    await syncNow();
  }

  const notYet = (): never => {
    throw new Error("flows arrive with Task 4");
  };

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
      else if (key === KEYS.pushHold) void syncNow();
    },
    onVisible: () => void syncNow(),
    onOnline: () => void syncNow(),
    turnOn: notYet,
    joinWithKit: notYet,
    replaceKit: notYet,
    reupload: notYet,
    turnOff: notYet,
    deleteBoard: notYet,
  };
}
