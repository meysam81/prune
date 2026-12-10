import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { memoryKV } from "../../board/lib/test-fixtures";
import type { AltchaJob } from "../altcha/client";
import { createClock } from "../clock";
import { formatKit } from "../crypto/kit";
import { deriveBoardKeys } from "../crypto/keys";
import { seq } from "../crypto/test-helpers";
import type { SyncEngine, SyncStatus } from "../engine/engine";
import { writeMarker } from "../marker";
import { SYNC_MSG as M } from "../messages";
import { memoryStore } from "../store/memory";
import { useSyncStore, type SyncStoreDeps } from "./sync";

const BOARD = "F0E48QNTG6MN1BRCVDQRVQX86M";
const OTHER = "0123456789ABCDEFGHJKMNPQRS";
const secret = seq(16, 0);
const job = (): AltchaJob => ({ result: async () => "p", renew: async () => "p", cancel: vi.fn() });

type Calls = Record<string, ReturnType<typeof vi.fn>>;

function engineDouble(status: SyncStatus = { kind: "off" }) {
  let s = status;
  const subs = new Set<(s: SyncStatus) => void>();
  const fns: Calls = {
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    syncNow: vi.fn(async () => {}),
    onStorage: vi.fn(),
    onVisible: vi.fn(),
    onOnline: vi.fn(),
    turnOn: vi.fn(async () => ({ kind: "on" })),
    joinWithKit: vi.fn(async () => ({ kind: "joined", merged: false })),
    replaceKit: vi.fn(async () => ({ kind: "replaced" })),
    reupload: vi.fn(async () => ({ kind: "ok" })),
    turnOff: vi.fn(async () => {}),
    deleteBoard: vi.fn(async () => "deleted"),
  };
  const engine = {
    ...fns,
    status: () => s,
    subscribe: (cb: (s: SyncStatus) => void) => (subs.add(cb), () => void subs.delete(cb)),
  } as unknown as SyncEngine;
  return {
    engine,
    fns,
    set(next: SyncStatus) {
      s = next;
      for (const cb of subs) cb(next);
    },
  };
}

function setup(o: Partial<SyncStoreDeps> & { status?: SyncStatus } = {}) {
  setActivePinia(createPinia());
  const dbl = engineDouble(o.status);
  const kv = memoryKV();
  const store = memoryStore();
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const toasts: string[] = [];
  const sync = useSyncStore();
  sync.init({
    engine: dbl.engine,
    available: true,
    kv,
    store,
    clock: createClock(),
    probe: async () => true,
    toast: (t) => void toasts.push(t),
    win,
    doc,
    ...o,
  });
  return { sync, dbl, kv, store, win, doc, toasts };
}

/** A valid board id that is not the one of `secret`. */
const otherBoard = async () => (await deriveBoardKeys(seq(16, 1))).boardId;
const on = (kv: ReturnType<typeof memoryKV>, boardId = BOARD) =>
  writeMarker(kv, { v: 1, boardId, state: "on" });

beforeEach(() => setActivePinia(createPinia()));

describe("start and listeners", () => {
  test("start() is called once at init, with sync off, and nothing else calls the network", async () => {
    const { dbl, win, doc } = setup();
    expect(dbl.fns.start).toHaveBeenCalledTimes(1);
    expect(dbl.fns.syncNow).not.toHaveBeenCalled();
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "prune:board" }));
    win.dispatchEvent(new Event("online"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(dbl.fns.onStorage).toHaveBeenCalledWith("prune:board");
    expect(dbl.fns.onOnline).toHaveBeenCalledTimes(1);
    expect(dbl.fns.onVisible).toHaveBeenCalledTimes(1);
    expect(dbl.fns.syncNow).not.toHaveBeenCalled();
    expect(dbl.fns.start).toHaveBeenCalledTimes(1);
  });

  test("a hidden page does not call onVisible; a null storage key is passed on", () => {
    const { dbl, win, doc } = setup();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(dbl.fns.onVisible).not.toHaveBeenCalled();
    win.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
    expect(dbl.fns.onStorage).toHaveBeenCalledWith(null);
  });

  test("a page restored from the back-forward cache is an open: persisted pageshow calls onVisible once", () => {
    const { sync, dbl, win } = setup();
    const show = (persisted: boolean) =>
      win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    show(false); // the ordinary first pageshow: the normal start already pulls
    expect(dbl.fns.onVisible).not.toHaveBeenCalled();
    show(true);
    expect(dbl.fns.onVisible).toHaveBeenCalledTimes(1);
    expect(dbl.fns.syncNow).not.toHaveBeenCalled();
    sync.stop();
    show(true);
    expect(dbl.fns.onVisible).toHaveBeenCalledTimes(1);
  });

  test("init twice does not start a second engine or double the listeners", () => {
    const { sync, dbl, win } = setup();
    sync.init({ engine: dbl.engine, available: true, toast: () => {}, win });
    win.dispatchEvent(new Event("online"));
    expect(dbl.fns.start).toHaveBeenCalledTimes(1);
    expect(dbl.fns.onOnline).toHaveBeenCalledTimes(1);
  });

  test("with the API off the store is unavailable and registers nothing", () => {
    setActivePinia(createPinia());
    const dbl = engineDouble();
    const win = new EventTarget();
    const add = vi.spyOn(win, "addEventListener");
    const sync = useSyncStore();
    sync.init({ engine: dbl.engine, kv: memoryKV(), toast: () => {}, win, doc: new EventTarget() });
    expect(sync.available).toBe(false);
    expect(sync.ready).toBe(false);
    expect(add).not.toHaveBeenCalled();
    expect(dbl.fns.start).not.toHaveBeenCalled();
  });

  test("stop removes the listeners and stops the engine", () => {
    const { sync, dbl, win } = setup();
    sync.stop();
    win.dispatchEvent(new Event("online"));
    expect(dbl.fns.onOnline).not.toHaveBeenCalled();
    expect(dbl.fns.stop).toHaveBeenCalled();
  });

  test("status follows the engine; isOn needs a marker and a device with keys", () => {
    const { sync, dbl, kv } = setup();
    expect(sync.isOn).toBe(false);
    on(kv);
    dbl.set({ kind: "synced" });
    expect(sync.status).toEqual({ kind: "synced" });
    expect(sync.isOn).toBe(true);
    dbl.set({ kind: "paused", reason: "gone" });
    expect(sync.isOn).toBe(true);
    dbl.set({ kind: "stopped" });
    expect(sync.isOn).toBe(false);
  });
});

describe("site data blocked", () => {
  test("a browser that throws on localStorage makes sync unavailable and registers nothing", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new DOMException("denied", "SecurityError");
      },
    });
    try {
      setActivePinia(createPinia());
      const dbl = engineDouble();
      const sync = useSyncStore();
      sync.init({
        engine: dbl.engine,
        available: true,
        toast: () => {},
        win: new EventTarget(),
        doc: new EventTarget(),
      });
      expect(sync.available).toBe(false);
      expect(sync.ready).toBe(false);
      expect(dbl.fns.start).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the probe", () => {
  test("runs once; when it fails the entry actions refuse and no engine call is made", async () => {
    const probe = vi.fn(async () => false);
    const { sync, dbl } = setup({ probe });
    await sync.probe();
    await sync.probe();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sync.supported).toBe(false);
    const code = await formatKit(secret);
    for (const out of [
      await sync.turnOn(secret, job()),
      await sync.join(code),
      await sync.replaceKit(secret, job()),
      await sync.reupload(job()),
    ]) {
      expect(out).toMatchObject({ ok: false, text: "Sync needs a newer browser" });
    }
    for (const name of ["turnOn", "joinWithKit", "replaceKit", "reupload"])
      expect(dbl.fns[name]).not.toHaveBeenCalled();
  });

  test("a probe that rejects is unknown: not unsupported, and not remembered", async () => {
    const probe = vi
      .fn<() => Promise<boolean | null>>()
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValue(true);
    const { sync } = setup({ probe });
    expect(await sync.probe()).toBeNull();
    expect(sync.supported).toBeNull();
    expect(await sync.probe()).toBe(true);
    expect(sync.supported).toBe(true);
  });

  test("unknown is never cached: the next call probes again until it is known", async () => {
    const probe = vi
      .fn<() => Promise<boolean | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(true);
    const { sync } = setup({ probe });
    expect(await sync.probe()).toBeNull();
    expect(await sync.probe()).toBeNull();
    expect(probe).toHaveBeenCalledTimes(2);
    expect(await sync.probe()).toBe(true);
    expect(await sync.probe()).toBe(true);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  test("an unknown probe does not block the entry actions", async () => {
    const { sync, dbl } = setup({ probe: async () => null });
    await sync.probe();
    expect(await sync.turnOn(secret, job())).toEqual({ ok: true, text: "Sync is on." });
    expect(dbl.fns.turnOn).toHaveBeenCalledTimes(1);
  });

  test("a device that already syncs keeps replace-kit when the probe stalls", async () => {
    const { sync, dbl, kv } = setup({ probe: async () => null, status: { kind: "synced" } });
    on(kv);
    await sync.probe();
    expect(sync.supported).toBeNull();
    expect(await sync.replaceKit(secret, job())).toMatchObject({ ok: true });
    expect(dbl.fns.replaceKit).toHaveBeenCalledTimes(1);
  });

  test("a definite yes is cached", async () => {
    const probe = vi.fn(async () => true);
    const { sync } = setup({ probe });
    await sync.probe();
    await sync.probe();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sync.supported).toBe(true);
  });

  test("two calls in flight share one probe", async () => {
    let finish: (v: boolean | null) => void = () => {};
    const probe = vi.fn(() => new Promise<boolean | null>((r) => (finish = r)));
    const { sync } = setup({ probe });
    const a = sync.probe();
    const b = sync.probe();
    finish(null);
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(probe).toHaveBeenCalledTimes(1);
    // The settled unknown is not kept: a later call starts a new probe.
    void sync.probe();
    expect(probe).toHaveBeenCalledTimes(2);
  });
});

describe("turn on", () => {
  test("success says Sync is on.", async () => {
    const { sync, dbl } = setup();
    expect(await sync.turnOn(secret, job())).toEqual({ ok: true, text: "Sync is on." });
    expect(dbl.fns.turnOn).toHaveBeenCalledTimes(1);
  });

  test("a marker or a pending record blocks turn on and replace before any engine call and says busy", async () => {
    const withMarker = setup({ status: { kind: "synced" } });
    on(withMarker.kv, await otherBoard());
    // A marker at submit time means another tab turned sync on first.
    expect(await withMarker.sync.turnOn(secret, job())).toEqual({
      ok: false,
      text: M.out.turnedOnElsewhere,
      refresh: true,
    });
    const withPending = setup();
    await withPending.store.savePending({ kind: "create", boardId: BOARD });
    expect(await withPending.sync.turnOn(secret, job())).toEqual({ ok: false, text: M.out.busy });
    expect(await withPending.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: M.out.busy,
    });
    // Sync was turned off, or this device stopped, under the open dialog: show the right view.
    const noMarker = setup();
    expect(await noMarker.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: "",
      refresh: true,
    });
    const stopped = setup({ status: { kind: "stopped" } });
    on(stopped.kv);
    expect(await stopped.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: "",
      refresh: true,
    });
    // On, with a record still pending: the pending check runs before the engine is called.
    const onPending = setup({ status: { kind: "synced" } });
    on(onPending.kv);
    await onPending.store.savePending({ kind: "create", boardId: BOARD });
    expect(await onPending.sync.replaceKit(secret, job())).toEqual({ ok: false, text: M.out.busy });
    expect(onPending.dbl.fns.replaceKit).not.toHaveBeenCalled();
    for (const t of [withMarker, withPending, noMarker, stopped]) {
      expect(t.dbl.fns.turnOn).not.toHaveBeenCalled();
      expect(t.dbl.fns.replaceKit).not.toHaveBeenCalled();
    }
  });

  test("a `refused` that raced a pending record shows busy, not the proof sentence", async () => {
    const t = setup();
    t.dbl.fns.turnOn!.mockImplementation(async () => {
      await t.store.savePending({ kind: "create", boardId: BOARD });
      return { kind: "refused" };
    });
    expect(await t.sync.turnOn(secret, job())).toEqual({ ok: false, text: M.out.busy });
  });

  test("a `refused` after another tab turned sync on moves the dialog to the new status", async () => {
    const t = setup();
    t.dbl.fns.turnOn!.mockImplementation(
      async () => (on(t.kv, await otherBoard()), { kind: "refused" }),
    );
    expect(await t.sync.turnOn(secret, job())).toEqual({
      ok: false,
      text: "Sync was turned on from another tab, with that tab's Recovery Kit. The kit shown here was not used and will not work: keep the other one, or replace the Recovery Kit below.",
      refresh: true,
    });
  });

  test("a `refused` with the preconditions still holding is the proof refusal", async () => {
    const t = setup();
    t.dbl.fns.turnOn!.mockResolvedValue({ kind: "refused" });
    expect(await t.sync.turnOn(secret, job())).toEqual({
      ok: false,
      text: "The server didn't accept the check. Try again.",
      retry: true,
    });
  });

  test.each([
    [{ kind: "slow" }, M.out.slow, { retry: true }],
    [{ kind: "restart" }, M.out.restart, { freshKit: true }],
    [{ kind: "full" }, M.out.full, {}],
    [{ kind: "rate", retryAfter: 30 }, M.out.rate, {}],
    [{ kind: "tooLarge" }, M.pause["too-large"], {}],
    [{ kind: "problem", reason: "integrity" }, M.pause.integrity, {}],
  ])("%j shows its row", async (result, text, extra) => {
    const t = setup();
    t.dbl.fns.turnOn!.mockResolvedValue(result);
    expect(await t.sync.turnOn(secret, job())).toEqual({ ok: false, text, ...extra });
  });
});

describe("replace the kit", () => {
  test("success says Recovery Kit replaced in the dialog too (the engine's notice is the toast)", async () => {
    const t = setup({ status: { kind: "synced" } });
    on(t.kv);
    expect(await t.sync.replaceKit(secret, job())).toEqual({
      ok: true,
      text: "Recovery Kit replaced",
    });
  });

  test("replaced elsewhere pauses with the replaced sentence and refreshes", async () => {
    const t = setup({ status: { kind: "synced" } });
    on(t.kv);
    t.dbl.fns.replaceKit!.mockResolvedValue({ kind: "replacedElsewhere" });
    expect(await t.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: M.pause.replaced,
      refresh: true,
    });
  });

  test("a raced `refused` (the marker moved) shows the error row and refreshes; pending shows busy", async () => {
    const t = setup({ status: { kind: "synced" } });
    on(t.kv);
    t.dbl.fns.replaceKit!.mockImplementation(
      async () => (on(t.kv, await otherBoard()), { kind: "refused" }),
    );
    expect(await t.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: M.out.error,
      refresh: true,
    });
    const p = setup({ status: { kind: "synced" } });
    on(p.kv);
    p.dbl.fns.replaceKit!.mockImplementation(async () => {
      await p.store.savePending({ kind: "create", boardId: BOARD });
      return { kind: "refused" };
    });
    expect(await p.sync.replaceKit(secret, job())).toEqual({ ok: false, text: M.out.busy });
  });

  test("a `refused` after this device stopped (same board, keys gone) shows the error row and refreshes", async () => {
    const t = setup({ status: { kind: "synced" } });
    on(t.kv);
    t.dbl.fns.replaceKit!.mockImplementation(async () => {
      t.dbl.set({ kind: "stopped" });
      return { kind: "refused" };
    });
    expect(await t.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: M.out.error,
      refresh: true,
    });
  });

  test("a `refused` with everything unchanged is the proof refusal", async () => {
    const t = setup({ status: { kind: "synced" } });
    on(t.kv);
    t.dbl.fns.replaceKit!.mockResolvedValue({ kind: "refused" });
    expect(await t.sync.replaceKit(secret, job())).toMatchObject({
      text: M.out.refused,
      retry: true,
    });
  });
});

describe("join", () => {
  test("a typo is caught before the engine is called", async () => {
    const t = setup();
    expect(await t.sync.join("ABC")).toEqual({ ok: false, text: M.join.length });
    expect(await t.sync.join("!!!!!!!!!!!!!!!!!!!!!!!!!!!!")).toEqual({
      ok: false,
      text: M.join.chars,
    });
    const code = await formatKit(secret);
    const bad = code.slice(0, -1) + (code.endsWith("0") ? "1" : "0");
    expect(await t.sync.join(bad)).toEqual({ ok: false, text: M.join.check });
    expect(t.dbl.fns.joinWithKit).not.toHaveBeenCalled();
  });

  test("joined says the merge sentence when something merged and Sync is on. when not", async () => {
    const t = setup();
    const code = await formatKit(secret);
    t.dbl.fns.joinWithKit!.mockResolvedValue({ kind: "joined", merged: true });
    expect(await t.sync.join(code)).toEqual({
      ok: true,
      text: "Sync is on. Your synced board is now on this device, merged with what was here.",
    });
    t.dbl.fns.joinWithKit!.mockResolvedValue({ kind: "joined", merged: false });
    expect(await t.sync.join(code)).toEqual({ ok: true, text: "Sync is on." });
  });

  test.each([
    [{ kind: "same" }, M.join.same],
    [{ kind: "notFound" }, M.join.notFound],
    [{ kind: "offline" }, M.out.offline],
    [{ kind: "problem", reason: "update" }, "Update prune to keep syncing"],
  ])("%j shows its row", async (result, text) => {
    const t = setup();
    t.dbl.fns.joinWithKit!.mockResolvedValue(result);
    expect(await t.sync.join(await formatKit(secret))).toEqual({ ok: false, text });
  });

  test("declined is not an error", async () => {
    const t = setup();
    t.dbl.fns.joinWithKit!.mockResolvedValue({ kind: "declined" });
    expect(await t.sync.join(await formatKit(secret))).toEqual({
      ok: false,
      text: "",
      declined: true,
    });
  });

  test("the switch question is passed on, except when the board is gone or replaced", async () => {
    const code = await formatKit(secret);
    const ask = async () => true;
    const ordinary = setup({ status: { kind: "synced" } });
    await ordinary.sync.join(code, ask);
    expect(ordinary.dbl.fns.joinWithKit).toHaveBeenCalledWith(secret, { confirmSwitch: ask });
    for (const reason of ["gone", "replaced"] as const) {
      const t = setup({ status: { kind: "paused", reason } });
      await t.sync.join(code, ask);
      expect(t.dbl.fns.joinWithKit).toHaveBeenCalledWith(secret, {});
    }
  });
});

describe("reupload, turn off, delete", () => {
  test("reupload error shows the error row and refreshes the dialog", async () => {
    const t = setup({ status: { kind: "paused", reason: "gone" } });
    t.dbl.fns.reupload!.mockResolvedValue({ kind: "error" });
    expect(await t.sync.reupload(job())).toEqual({ ok: false, text: M.out.error, refresh: true });
    t.dbl.fns.reupload!.mockResolvedValue({ kind: "ok" });
    expect(await t.sync.reupload(job())).toEqual({ ok: true, text: "Sync is on." });
    t.dbl.fns.reupload!.mockResolvedValue({ kind: "offline" });
    expect(await t.sync.reupload(job())).toEqual({ ok: false, text: M.out.offline });
    t.dbl.fns.reupload!.mockResolvedValue({ kind: "full" });
    expect(await t.sync.reupload(job())).toEqual({ ok: false, text: M.out.full });
  });

  test("delete: deleted is ok, offline and error have their rows", async () => {
    const t = setup();
    expect(await t.sync.deleteBoard()).toEqual({ ok: true, text: "" });
    t.dbl.fns.deleteBoard!.mockResolvedValue("offline");
    expect(await t.sync.deleteBoard()).toEqual({ ok: false, text: M.out.offline });
    t.dbl.fns.deleteBoard!.mockResolvedValue("error");
    expect(await t.sync.deleteBoard()).toEqual({ ok: false, text: M.out.error, refresh: true });
  });

  test("turn off calls the engine once", async () => {
    const t = setup();
    expect(await t.sync.turnOff()).toEqual({ ok: true, text: "" });
    expect(t.dbl.fns.turnOff).toHaveBeenCalledTimes(1);
  });
});

describe("offline results", () => {
  test("a create or replace that is offline while paused for the clock shows the clock sentence", async () => {
    const t = setup({ status: { kind: "paused", reason: "clock" } });
    on(t.kv);
    t.dbl.fns.turnOn!.mockResolvedValue({ kind: "offline" });
    t.dbl.fns.replaceKit!.mockResolvedValue({ kind: "offline" });
    // turn on needs no marker; a stopped marker-less device is fine
    const fresh = setup({ status: { kind: "paused", reason: "clock" } });
    fresh.dbl.fns.turnOn!.mockResolvedValue({ kind: "offline" });
    expect(await fresh.sync.turnOn(secret, job())).toEqual({
      ok: false,
      text: "This device's clock and the sync server disagree by more than a day.",
    });
    expect(await t.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: "This device's clock and the sync server disagree by more than a day.",
    });
  });

  test("a pause for another reason does not borrow the clock sentence", async () => {
    const t = setup({ status: { kind: "paused", reason: "error" } });
    t.dbl.fns.turnOn!.mockResolvedValue({ kind: "offline" });
    expect(await t.sync.turnOn(secret, job())).toEqual({ ok: false, text: M.out.offlineCreate });
  });

  test("with any other status each flow shows its own offline sentence", async () => {
    const t = setup({ status: { kind: "offline" } });
    t.dbl.fns.turnOn!.mockResolvedValue({ kind: "offline" });
    expect(await t.sync.turnOn(secret, job())).toEqual({ ok: false, text: M.out.offlineCreate });
    on(t.kv);
    t.dbl.fns.replaceKit!.mockResolvedValue({ kind: "offline" });
    expect(await t.sync.replaceKit(secret, job())).toEqual({
      ok: false,
      text: M.out.replacePending,
    });
  });
});

describe("storage exceptions and the busy flag", () => {
  test("each of the six flows rejecting shows the storage sentence and clears busy", async () => {
    const code = await formatKit(secret);
    const run: [
      string,
      (t: ReturnType<typeof setup>) => Promise<unknown>,
      (t: ReturnType<typeof setup>) => void,
    ][] = [
      ["turnOn", (t) => t.sync.turnOn(secret, job()), () => {}],
      ["joinWithKit", (t) => t.sync.join(code), () => {}],
      ["replaceKit", (t) => t.sync.replaceKit(secret, job()), (t) => on(t.kv)],
      ["reupload", (t) => t.sync.reupload(job()), () => {}],
      ["turnOff", (t) => t.sync.turnOff(), () => {}],
      ["deleteBoard", (t) => t.sync.deleteBoard(), () => {}],
    ];
    for (const [name, call, prep] of run) {
      const t = setup({ status: { kind: "synced" } });
      prep(t);
      t.dbl.fns[name]!.mockRejectedValue(new DOMException("quota", "QuotaExceededError"));
      expect(await call(t), name).toEqual({ ok: false, text: M.out.storage });
      expect(t.sync.busy, name).toBe(false);
      // the dialog stays usable: the next call goes through
      t.dbl.fns[name]!.mockReset();
      t.dbl.fns[name]!.mockResolvedValue(
        {
          turnOn: { kind: "on" },
          joinWithKit: { kind: "same" },
          replaceKit: { kind: "replaced" },
          reupload: { kind: "ok" },
          turnOff: undefined,
          deleteBoard: "deleted",
        }[name],
      );
      expect(await call(t), name).not.toEqual({ ok: false, text: M.out.storage });
    }
  });

  test("Sync now is skipped while a flow is pending, and runs otherwise", async () => {
    const t = setup();
    let release: (v: { kind: "on" }) => void = () => {};
    t.dbl.fns.turnOn!.mockReturnValue(new Promise((r) => (release = r)));
    const pending = t.sync.turnOn(secret, job());
    await vi.waitFor(() => expect(t.sync.busy).toBe(true));
    await t.sync.syncNow();
    expect(t.dbl.fns.syncNow).not.toHaveBeenCalled();
    release({ kind: "on" });
    await pending;
    expect(t.sync.busy).toBe(false);
    await t.sync.syncNow();
    expect(t.dbl.fns.syncNow).toHaveBeenCalledTimes(1);
  });

  test("a second flow while one runs is refused with busy", async () => {
    const t = setup();
    let release: (v: { kind: "on" }) => void = () => {};
    t.dbl.fns.turnOn!.mockReturnValue(new Promise((r) => (release = r)));
    const first = t.sync.turnOn(secret, job());
    await vi.waitFor(() => expect(t.sync.busy).toBe(true));
    expect(await t.sync.deleteBoard()).toEqual({ ok: false, text: M.out.busy });
    expect(t.dbl.fns.deleteBoard).not.toHaveBeenCalled();
    release({ kind: "on" });
    await first;
  });
});

describe("notices", () => {
  test("the engine's notices become toasts; a resumed restart uses the resume-refused row", () => {
    const t = setup();
    t.sync.onNotice({ kind: "rollback" });
    t.sync.onNotice({ kind: "replaced" });
    t.sync.onNotice({ kind: "resume-refused", refusal: { kind: "restart" } });
    t.sync.onNotice({ kind: "resume-refused", refusal: { kind: "full" } });
    expect(t.toasts).toEqual([
      M.out.rollback,
      "Recovery Kit replaced",
      "Sync couldn't be turned on. Open Sync to try again.",
      M.out.full,
    ]);
  });

  test("the clock notice is a toast", () => {
    const clock = createClock();
    const t = setup({ clock });
    clock.learn(new Date(Date.now() + 11 * 60_000).toUTCString());
    expect(t.toasts).toEqual(["This device's clock is off; prune is correcting for it."]);
  });
});

describe("turnedOnElsewhere", () => {
  const ELSEWHERE = M.out.turnedOnElsewhere;
  const ownBoard = async () => (await deriveBoardKeys(secret)).boardId;

  test("null without a marker, and while the other create is in flight", async () => {
    const { sync, kv, store } = setup();
    expect(await sync.turnedOnElsewhere(secret)).toBeNull();
    on(kv, await otherBoard());
    await store.savePending({ kind: "create", boardId: BOARD });
    expect(await sync.turnedOnElsewhere(secret)).toBeNull();
  });

  test("another board in the marker: the kit was never used", async () => {
    const { sync, kv } = setup();
    on(kv, await otherBoard());
    expect(await sync.turnedOnElsewhere(secret)).toEqual({
      ok: false,
      text: ELSEWHERE,
      refresh: true,
    });
  });

  test("the marker names the board of this very kit: it stays valid", async () => {
    const { sync, kv } = setup();
    on(kv, await ownBoard());
    expect(await sync.turnedOnElsewhere(secret)).toEqual({ ok: true, text: M.out.on });
  });

  test("no kit held: the sentence for another board", async () => {
    const { sync, kv } = setup();
    on(kv, await ownBoard());
    expect(await sync.turnedOnElsewhere(null)).toMatchObject({ ok: false, text: ELSEWHERE });
  });

  test("a kit that derives no board counts as another board", async () => {
    const { sync, kv } = setup();
    on(kv, await otherBoard());
    expect(await sync.turnedOnElsewhere(new Uint8Array(3))).toMatchObject({ text: ELSEWHERE });
  });

  test("a store that throws leaves the kit alone, and the next check works", async () => {
    const { sync, kv, store } = setup();
    on(kv, await otherBoard());
    const real = store.loadPending.bind(store);
    store.loadPending = () => Promise.reject(new Error("idb"));
    expect(await sync.turnedOnElsewhere(secret)).toBeNull();
    store.loadPending = real;
    expect(await sync.turnedOnElsewhere(secret)).toMatchObject({ text: ELSEWHERE });
  });

  /** A flow of this tab: busy until `release()`. */
  async function busyFlow(
    sync: ReturnType<typeof setup>["sync"],
    dbl: ReturnType<typeof setup>["dbl"],
  ) {
    let release!: () => void;
    dbl.fns.deleteBoard!.mockImplementation(
      () => new Promise((res) => (release = () => res("deleted"))),
    );
    const flow = sync.deleteBoard();
    await vi.waitFor(() => expect(sync.busy).toBe(true));
    return async () => {
      release();
      await flow;
    };
  }

  test("null while this tab runs a flow, without reading the store", async () => {
    const { sync, dbl, kv, store } = setup();
    on(kv, await otherBoard());
    const read = vi.spyOn(store, "loadPending");
    const end = await busyFlow(sync, dbl);
    expect(await sync.turnedOnElsewhere(secret)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await end();
  });

  test("null when a flow starts while the record is being read", async () => {
    const { sync, dbl, kv, store } = setup();
    on(kv, await otherBoard());
    const real = store.loadPending.bind(store);
    let open!: () => void;
    const gate = new Promise<void>((res) => (open = res));
    store.loadPending = async () => (await gate, real());
    const check = sync.turnedOnElsewhere(secret);
    const end = await busyFlow(sync, dbl);
    open();
    expect(await check).toBeNull();
    await end();
  });

  test("null when a flow starts while the kit is being compared", async () => {
    const { sync, dbl, kv } = setup();
    on(kv, await ownBoard());
    const real = crypto.subtle.deriveBits.bind(crypto.subtle);
    let open!: () => void;
    const gate = new Promise<void>((res) => (open = res));
    const derive = vi
      .spyOn(crypto.subtle, "deriveBits")
      .mockImplementation(async (...a: Parameters<typeof real>) => (await gate, real(...a)));
    const check = sync.turnedOnElsewhere(secret);
    await vi.waitFor(() => expect(derive).toHaveBeenCalled()); // past both reads
    const end = await busyFlow(sync, dbl);
    open();
    expect(await check).toBeNull();
    derive.mockRestore();
    await end();
  });

  test("a refused turn-on whose marker is its own kit is on, not raced", async () => {
    const t = setup();
    const own = await ownBoard();
    t.dbl.fns.turnOn!.mockImplementation(async () => (on(t.kv, own), { kind: "refused" }));
    expect(await t.sync.turnOn(secret, job())).toEqual({ ok: true, text: M.out.on });
  });

  test("turn-on that finds a marker for its own kit says it is on; another board says raced", async () => {
    const own = setup();
    on(own.kv, await ownBoard());
    expect(await own.sync.turnOn(secret, job())).toEqual({ ok: true, text: M.out.on });
    expect(own.dbl.fns.turnOn).not.toHaveBeenCalled();
    const other = setup();
    on(other.kv, await otherBoard());
    expect(await other.sync.turnOn(secret, job())).toMatchObject({
      ok: false,
      text: M.out.turnedOnElsewhere,
      refresh: true,
    });
  });
});
