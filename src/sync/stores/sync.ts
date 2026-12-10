// The Pinia face of the sync engine: availability, the browser probe, the status, and the
// rules the dialog relies on (which preconditions guard each flow, what an ambiguous
// `refused` means, which sentence each result gets). The dialog only shows what this returns.
import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { browserKV, type KV } from "../../board/lib/kv";
import { config } from "../../config";
import { request } from "../../lib/api";
import { startAltcha, type AltchaJob } from "../altcha/client";
import type { AltchaChallenge } from "../altcha/solve";
import { clock as realClock, type Clock } from "../clock";
import type { Bytes } from "../crypto/bytes";
import { parseKit } from "../crypto/kit";
import { deriveBoardKeys } from "../crypto/keys";
import { probeSync } from "../crypto/probe";
import {
  createEngine,
  type BoardPort,
  type SyncEngine,
  type SyncNotice,
  type SyncStatus,
} from "../engine/engine";
import { browserFlowLock } from "../engine/lock";
import { createBoardTransport } from "../engine/transport";
import { readMarker, type Marker } from "../marker";
import { SYNC_MSG } from "../messages";
import { idbStore } from "../store/idb";
import type { SyncStore } from "../store/types";
import { joinErrorText, noticeText, pauseText, refusalText } from "../ui-logic";

/** What a flow tells the dialog: a sentence, and what to do next. */
export interface Outcome {
  ok: boolean;
  /** Empty when the status line already says it all. */
  text: string;
  /** Show a new kit (the code was taken). */
  freshKit?: true;
  /** Offer "Try again" with the same kit and a new job. */
  retry?: true;
  /** The status changed under the dialog: show the view for it. */
  refresh?: true;
  /** The user said no to the switch question. */
  declined?: true;
}

export interface SyncStoreDeps {
  /** A test double; otherwise the real engine is built from the parts below. */
  engine?: SyncEngine;
  available?: boolean;
  kv?: KV;
  store?: SyncStore;
  clock?: Clock;
  probe?: () => Promise<boolean | null>;
  newJob?: () => AltchaJob;
  /** The board, as the engine sees it (required unless `engine` is given). */
  port?: BoardPort;
  /** Shows a short message (the board store's `notify`). */
  toast: (text: string) => void;
  win?: EventTarget;
  doc?: EventTarget & { visibilityState?: string };
}

async function fetchChallenge(): Promise<AltchaChallenge> {
  const res = await request<AltchaChallenge>("GET", "/altcha/challenge");
  if (res.data === undefined) throw new Error("no challenge");
  return res.data;
}

export const useSyncStore = defineStore("sync", () => {
  const available = ref(false);
  const ready = ref(false);
  const supported = ref<boolean | null>(null);
  const status = ref<SyncStatus>({ kind: "off" });
  const marker = shallowRef<Marker | null>(null);
  /** A flow call is pending. */
  const busy = ref(false);

  let engine: SyncEngine | null = null;
  let kv: KV | null = null;
  let store: SyncStore | null = null;
  let probeFn: () => Promise<boolean | null> = probeSync;
  let newJob: () => AltchaJob = () => startAltcha(fetchChallenge);
  let toast: (text: string) => void = () => {};
  let probing: Promise<boolean | null> | null = null;
  let dispose: (() => void) | null = null;

  /** Marker present and this device holds the keys: sync is running (or paused) here. */
  const isOn = computed(() => marker.value !== null && status.value.kind !== "stopped");

  function refreshMarker(): void {
    marker.value = kv ? readMarker(kv) : null;
  }

  function init(deps: SyncStoreDeps): void {
    available.value = deps.available ?? config.api.mode !== "off";
    if (!available.value || ready.value) return;
    try {
      kv = deps.kv ?? browserKV(window.localStorage);
    } catch {
      available.value = false; // site data is blocked: the board is read-only anyway
      return;
    }
    store = deps.store ?? idbStore();
    probeFn = deps.probe ?? probeSync;
    newJob = deps.newJob ?? newJob;
    toast = deps.toast;
    const theClock = deps.clock ?? realClock;
    theClock.setNotifier(() => toast(SYNC_MSG.out.clockOff));

    if (deps.engine) engine = deps.engine;
    else {
      if (!deps.port) throw new Error("sync: a board port is required");
      engine = createEngine({
        store,
        kv,
        clock: theClock,
        port: deps.port,
        lock: browserFlowLock(),
        transport: (keys) => createBoardTransport({ request, clock: theClock, keys }),
        altcha: () => newJob(),
        notify: onNotice,
        isVisible: () => document.visibilityState === "visible",
      });
    }
    const e = engine;
    status.value = e.status();
    refreshMarker();
    const off = e.subscribe((s) => {
      status.value = s;
      refreshMarker();
    });

    const win = deps.win ?? window;
    const doc = deps.doc ?? document;
    const onStorage = (ev: Event) => {
      e.onStorage((ev as StorageEvent).key ?? null);
      refreshMarker();
    };
    const onVisibility = () => {
      if (doc.visibilityState === "visible") e.onVisible();
    };
    const onOnline = () => e.onOnline();
    // A page restored from the back-forward cache is an open; Safari does not reliably send
    // `visibilitychange` for it. An ordinary first `pageshow` is not: the start pulls already.
    const onPageShow = (ev: Event) => {
      if ((ev as PageTransitionEvent).persisted) e.onVisible();
    };
    win.addEventListener("storage", onStorage);
    win.addEventListener("online", onOnline);
    win.addEventListener("pageshow", onPageShow);

    doc.addEventListener("visibilitychange", onVisibility);
    dispose = () => {
      off();
      win.removeEventListener("storage", onStorage);
      win.removeEventListener("online", onOnline);
      win.removeEventListener("pageshow", onPageShow);
      doc.removeEventListener("visibilitychange", onVisibility);
      e.stop();
      ready.value = false;
    };
    ready.value = true;
    // Called once, even when sync is off: this is how a device with a marker resumes.
    void e.start().catch(() => {});
  }

  function stop(): void {
    dispose?.();
    dispose = null;
  }

  function onNotice(n: SyncNotice): void {
    toast(noticeText(n));
  }

  /**
   * Whether this browser can sync: true or false once known (kept for the page), null while
   * unknown (a stalled or failed probe is not kept, so the next call tries again). Calls made
   * while one probe runs share it.
   */
  function probe(): Promise<boolean | null> {
    if (supported.value !== null) return Promise.resolve(supported.value);
    probing ??= probeFn()
      .catch(() => null)
      .then((ok) => {
        supported.value = ok;
        probing = null;
        return ok;
      });
    return probing;
  }

  const unsupported = (): Outcome => ({ ok: false, text: SYNC_MSG.unsupported });

  /** The clock sentence replaces "offline" when the engine paused for the clock. */
  function offlineText(flow: string): string {
    const s = engine?.status();
    return s?.kind === "paused" && s.reason === "clock" ? pauseText("clock") : flow;
  }

  async function preconditions(): Promise<{ marker: Marker | null; pending: boolean }> {
    refreshMarker();
    return { marker: marker.value, pending: (await store!.loadPending()) !== null };
  }

  /** One flow at a time in this tab; a storage exception becomes its sentence. */
  async function guarded(fn: () => Promise<Outcome>): Promise<Outcome> {
    if (busy.value) return { ok: false, text: SYNC_MSG.out.busy };
    busy.value = true;
    try {
      return await fn();
    } catch {
      return { ok: false, text: SYNC_MSG.out.storage };
    } finally {
      busy.value = false;
      refreshMarker();
    }
  }

  const busyOutcome = (): Outcome => ({ ok: false, text: SYNC_MSG.out.busy });
  /** A create or replace result the two share. */
  function createFailure(
    r: Exclude<Awaited<ReturnType<SyncEngine["turnOn"]>>, { kind: "on" } | { kind: "offline" }>,
  ): Outcome {
    switch (r.kind) {
      case "restart":
        return { ok: false, text: refusalText(r), freshKit: true };
      case "slow":
      case "refused":
        return { ok: false, text: refusalText(r), retry: true };
      default:
        return { ok: false, text: refusalText(r) };
    }
  }

  /** A turn-on that lost to another tab: the kit on screen was never used. */
  const raced = (): Outcome => ({ ok: false, text: SYNC_MSG.out.turnedOnElsewhere, refresh: true });

  /**
   * The marker names a board that exists or is being made, and this dialog holds `secret`:
   * when the kit derives that very board, it is the kit of the turn-on (another tab of this
   * device resumed our own create) and stays valid; otherwise it was never used.
   */
  async function ownKitOrRaced(secret: Bytes | null): Promise<Outcome> {
    refreshMarker();
    if (secret === null || marker.value === null) return raced();
    try {
      const keys = await deriveBoardKeys(secret);
      if (keys.boardId === marker.value.boardId) return { ok: true, text: SYNC_MSG.out.on };
    } catch {
      // a kit that derives no board cannot be the marker's
    }
    return raced();
  }

  /**
   * Another tab's turn-on has finished: the marker names a board and no create is pending.
   * Returns what the kit view shows then (`ownKitOrRaced`), or null while this tab runs a
   * flow of its own, while the other create is still in flight, and when nothing was turned on.
   */
  async function turnedOnElsewhere(secret: Bytes | null): Promise<Outcome | null> {
    if (busy.value || !store) return null;
    refreshMarker();
    if (marker.value === null) return null;
    try {
      if ((await store.loadPending()) !== null) return null;
    } catch {
      return null;
    }
    const out = await ownKitOrRaced(secret);
    return busy.value ? null : out;
  }

  function turnOn(secret: Bytes, job: AltchaJob): Promise<Outcome> {
    return guarded(async () => {
      if (supported.value === false) return unsupported();
      const pre = await preconditions();
      if (pre.pending) return busyOutcome();
      // Turn on is only offered without a marker, so one here means another tab got there first.
      if (pre.marker !== null) return ownKitOrRaced(secret);
      const r = await engine!.turnOn(secret, job);
      switch (r.kind) {
        case "on":
          return { ok: true, text: SYNC_MSG.out.on };
        case "offline":
          return { ok: false, text: offlineText(SYNC_MSG.out.offlineCreate) };
        case "refused": {
          // The engine says `refused` for a proof the server turned down and for a race with
          // another tab; only the first is a message about the check.
          const now = await preconditions();
          if (now.pending) return busyOutcome();
          if (now.marker !== null) return ownKitOrRaced(secret);
          return createFailure(r);
        }
        default:
          return createFailure(r);
      }
    });
  }

  function replaceKit(secret: Bytes, job: AltchaJob): Promise<Outcome> {
    return guarded(async () => {
      if (supported.value === false) return unsupported();
      const pre = await preconditions();
      if (pre.pending) return busyOutcome();
      // Sync was turned off, or this device stopped, since the dialog showed the manage view.
      if (pre.marker === null || status.value.kind === "stopped") {
        return { ok: false, text: "", refresh: true };
      }
      const before = pre.marker.boardId;
      const r = await engine!.replaceKit(secret, job);
      switch (r.kind) {
        case "replaced":
          // The engine's notice toasts it; the dialog's live region says it too (it is modal).
          return { ok: true, text: SYNC_MSG.out.replaced };
        case "replacedElsewhere":
          return { ok: false, text: pauseText("replaced"), refresh: true };
        case "offline":
          return { ok: false, text: offlineText(SYNC_MSG.out.replacePending) };
        case "refused": {
          const now = await preconditions();
          if (now.pending) return busyOutcome();
          if (now.marker?.boardId !== before || engine!.status().kind === "stopped") {
            return { ok: false, text: SYNC_MSG.out.error, refresh: true };
          }
          return createFailure(r);
        }
        default:
          return createFailure(r);
      }
    });
  }

  function join(text: string, ask?: () => Promise<boolean>): Promise<Outcome> {
    return guarded(async () => {
      if (supported.value === false) return unsupported();
      const parsed = await parseKit(text);
      if (!parsed.ok) return { ok: false, text: joinErrorText(parsed.reason) };
      const s = engine!.status();
      // A board that is gone or replaced has nothing to merge into: no question to ask.
      const askable = !(s.kind === "paused" && (s.reason === "gone" || s.reason === "replaced"));
      const r = await engine!.joinWithKit(
        parsed.secret,
        askable && ask ? { confirmSwitch: ask } : {},
      );
      switch (r.kind) {
        case "joined":
          return { ok: true, text: r.merged ? SYNC_MSG.out.merged : SYNC_MSG.out.on };
        case "same":
          return { ok: false, text: SYNC_MSG.join.same };
        case "notFound":
          return { ok: false, text: SYNC_MSG.join.notFound };
        case "declined":
          return { ok: false, text: "", declined: true };
        case "problem":
          return { ok: false, text: pauseText(r.reason) };
        case "offline":
          return { ok: false, text: SYNC_MSG.out.offline };
      }
    });
  }

  function reupload(job: AltchaJob): Promise<Outcome> {
    return guarded(async () => {
      if (supported.value === false) return unsupported();
      const r = await engine!.reupload(job);
      switch (r.kind) {
        case "ok":
          return { ok: true, text: SYNC_MSG.out.on };
        case "offline":
          return { ok: false, text: SYNC_MSG.out.offline };
        case "error":
          return { ok: false, text: SYNC_MSG.out.error, refresh: true };
        default:
          return createFailure(r);
      }
    });
  }

  function turnOff(): Promise<Outcome> {
    return guarded(async () => {
      await engine!.turnOff();
      return { ok: true, text: "" };
    });
  }

  function deleteBoard(): Promise<Outcome> {
    return guarded(async () => {
      const r = await engine!.deleteBoard();
      if (r === "deleted") return { ok: true, text: "" };
      return r === "offline"
        ? { ok: false, text: SYNC_MSG.out.offline }
        : { ok: false, text: SYNC_MSG.out.error, refresh: true };
    });
  }

  /** "Sync now" (it bypasses a server wait and a sticky pause); never while a flow runs. */
  async function syncNow(): Promise<void> {
    if (busy.value || !engine) return;
    await engine.syncNow();
  }

  return {
    available,
    ready,
    supported,
    status,
    marker,
    busy,
    isOn,
    init,
    stop,
    probe,
    newJob: () => newJob(),
    onNotice,
    turnedOnElsewhere,
    turnOn,
    replaceKit,
    join,
    reupload,
    turnOff,
    deleteBoard,
    syncNow,
  };
});
