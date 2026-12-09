import { describe, expect, test, vi } from "vitest";
import { createClock } from "./clock";

const REAL = Date.parse("2026-12-01T09:00:00Z");
const header = (offsetMs: number) => new Date(REAL + offsetMs).toUTCString();
const make = () => createClock(() => REAL);

describe("clock", () => {
  test("a small offset is ignored, a larger one applied", () => {
    const c = make();
    c.learn(header(5_000));
    expect(c.offsetMs()).toBe(0);
    c.learn(header(90_000));
    expect(c.now()).toBe(REAL + 90_000);
  });

  test("beyond 10 minutes the notifier fires once", () => {
    const c = make();
    const cb = vi.fn();
    c.setNotifier(cb);
    c.learn(header(11 * 60_000));
    c.learn(header(12 * 60_000));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test("23 hours is applied; 25 hours never is and disagrees until a sane header arrives", () => {
    const c = make();
    c.learn(header(-23 * 3_600_000));
    expect(c.offsetMs()).toBe(-23 * 3_600_000);
    expect(c.disagrees()).toBe(false);
    c.learn(header(25 * 3_600_000));
    expect(c.offsetMs()).toBe(0);
    expect(c.disagrees()).toBe(true);
    c.learn(header(1_000));
    expect(c.disagrees()).toBe(false);
  });

  test("null and garbage change nothing", () => {
    const c = make();
    c.learn(header(90_000));
    c.learn(null);
    c.learn("not a date");
    expect(c.offsetMs()).toBe(90_000);
  });
});
