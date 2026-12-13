import { expect, test, vi } from "vitest";
import { CHECK_INTERVAL_MS, createUpdateCheck } from "./update";

const OLD = "/_astro/BoardApp.old.js";
const NEW = "/_astro/BoardApp.new.js";

function rig(served: () => Promise<string | null>, running: string | null = OLD) {
  let t = 1_000_000;
  const spy = vi.fn(served);
  const check = createUpdateCheck({ running, served: spy, now: () => t });
  return { check, spy, advance: (ms: number) => void (t += ms) };
}

test("nothing is fetched before the interval has passed since load", async () => {
  const r = rig(async () => NEW);
  expect(await r.check()).toBe(false);
  r.advance(CHECK_INTERVAL_MS - 1);
  expect(await r.check()).toBe(false);
  expect(r.spy).not.toHaveBeenCalled();
});

test("a newer build is reported", async () => {
  const r = rig(async () => NEW);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(true);
  expect(r.spy).toHaveBeenCalledTimes(1);
});

test("reports once, then never fetches again", async () => {
  const r = rig(async () => NEW);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(true);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(false);
  expect(r.spy).toHaveBeenCalledTimes(1);
});

test("the same build is not reported, and is asked about again after the interval", async () => {
  const r = rig(async () => OLD);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(false);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(false);
  expect(r.spy).toHaveBeenCalledTimes(2);
});

test("a page without the board (a captive portal) is not a newer build", async () => {
  const r = rig(async () => null);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(false);
  expect(r.spy).toHaveBeenCalledTimes(1);
});

test("a failed fetch reports nothing and does not use up the interval", async () => {
  let online = false;
  const r = rig(() => (online ? Promise.resolve(NEW) : Promise.reject(new TypeError("offline"))));
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(false);
  // The network is back a moment later: the next wake asks again at once.
  online = true;
  r.advance(3_000);
  expect(await r.check()).toBe(true);
  expect(r.spy).toHaveBeenCalledTimes(2);
});

test("a burst of calls against a host out of reach is still one fetch", async () => {
  const r = rig(() => Promise.reject(new TypeError("offline")));
  r.advance(CHECK_INTERVAL_MS);
  expect(await Promise.all([r.check(), r.check(), r.check()])).toEqual([false, false, false]);
  expect(r.spy).toHaveBeenCalledTimes(1);
});

test("a burst of calls (visibilitychange, pageshow and focus together) is one fetch", async () => {
  const r = rig(async () => NEW);
  r.advance(CHECK_INTERVAL_MS);
  expect(await Promise.all([r.check(), r.check(), r.check()])).toEqual([true, false, false]);
  expect(r.spy).toHaveBeenCalledTimes(1);
});

test("a tab with no board URL never fetches", async () => {
  const r = rig(async () => NEW, null);
  r.advance(CHECK_INTERVAL_MS);
  expect(await r.check()).toBe(false);
  expect(r.spy).not.toHaveBeenCalled();
});

test("a clock set back does not stop the check", async () => {
  const r = rig(async () => NEW);
  r.advance(-3_600_000);
  expect(await r.check()).toBe(true);
  expect(r.spy).toHaveBeenCalledTimes(1);
});
