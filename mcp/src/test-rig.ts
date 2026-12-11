// Test-only: a fake sync server holding one board, a "browser" device that made it, and the
// MCP device on the same kit. It imports the device and the tools it tests; it never loads
// the entry (main.ts), which starts the server on stdio.
import { ApiError, type RequestFn } from "../../src/lib/api";
import type { Bytes } from "../../src/sync/crypto/bytes";
import { createFakeServer } from "../../src/sync/engine/fake-api";
import { attach } from "../../src/sync/engine/rig";
import { fakeTimers, newDevice, seedDevice, testSecret } from "../../src/sync/engine/test-support";
import { createDevice, type Device } from "./device";
import { answer, tools } from "./tools";

export async function rig(o: { secret?: number; kit?: Bytes } = {}) {
  const server = createFakeServer();
  const browser = newDevice();
  const secret = await testSecret(o.secret ?? 0);
  const { keys } = await seedDevice(browser, server, secret, { create: true });
  const tab = attach(browser, server, keys);
  const lines: string[] = [];
  /** Set to lose the answer of the next PUT after the server stored it. */
  const lose = { nextPut: false };
  /** Runs once, right before the device's next PUT reaches the server. */
  const before: { nextPut: (() => Promise<void>) | null } = { nextPut: null };
  const request: RequestFn = async (method, path, init) => {
    if (method === "PUT" && before.nextPut) {
      const run = before.nextPut;
      before.nextPut = null;
      await run();
    }
    const r = await server.request(method, path, init);
    if (method === "PUT" && lose.nextPut) {
      lose.nextPut = false;
      throw new ApiError(0, "network");
    }
    return r as never;
  };
  // A clock that never repeats a millisecond, so records made back to back keep their order.
  let tick = Date.now();
  const device = createDevice({
    secret: o.kit ?? new Uint8Array(secret),
    request,
    log: (line) => lines.push(line),
    now: () => ++tick,
    timers: fakeTimers(),
  });
  /**
   * A second MCP device on the same kit and server. Its clock runs 10 s ahead of the rig's
   * (under the 30 s the clock would correct), so its edit of a record is the later one.
   */
  const other = () =>
    createDevice({
      secret: new Uint8Array(secret),
      request: server.request,
      log: () => undefined,
      now: () => Date.now() + 10_000,
      timers: fakeTimers(),
    });
  return { server, browser, tab, keys, device, lines, lose, before, other };
}

export type Called = { ok: true; data: Record<string, any> } | { ok: false; text: string };

/** Calls a tool the way the SDK does: the input schema first, then the handler. */
export async function call(device: Device, name: string, args: unknown = {}): Promise<Called> {
  const t = tools(device).find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  const parsed = t.config.inputSchema.safeParse(args);
  if (!parsed.success) return { ok: false, text: "input" };
  const r = await answer(t, parsed.data, () => undefined);
  if ("isError" in r) return { ok: false, text: r.content[0]!.text };
  // The SDK checks a result against the tool's output schema after the change is made: a
  // mismatch there would be an error for a write that happened.
  const checked = t.config.outputSchema.safeParse(r.structuredContent);
  if (!checked.success) throw new Error(`${name} returned a result its output schema rejects`);
  return { ok: true, data: r.structuredContent as Record<string, any> };
}
