import { describe, expect, test, vi } from "vitest";
import { memoryFlowLock } from "./lock";

const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};

describe("memoryFlowLock", () => {
  test("tryRun while a run is pending does nothing", async () => {
    const lock = memoryFlowLock();
    const g = gate();
    const first = lock.run(() => g.p);
    const fn = vi.fn(async () => 1);
    expect(await lock.tryRun(fn)).toEqual({ ran: false });
    expect(fn).not.toHaveBeenCalled();
    g.open();
    await first;
  });

  test("two runs execute one after the other", async () => {
    const lock = memoryFlowLock();
    const order: string[] = [];
    const g = gate();
    const a = lock.run(async () => {
      order.push("a1");
      await g.p;
      order.push("a2");
    });
    const b = lock.run(async () => void order.push("b"));
    await Promise.resolve();
    g.open();
    await Promise.all([a, b]);
    expect(order).toEqual(["a1", "a2", "b"]);
  });

  test("tryRun on a free lock runs and releases it, also when the function throws", async () => {
    const lock = memoryFlowLock();
    expect(await lock.tryRun(async () => 7)).toEqual({ ran: true, value: 7 });
    await expect(
      lock.tryRun(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await lock.tryRun(async () => 8)).toEqual({ ran: true, value: 8 });
  });
});
