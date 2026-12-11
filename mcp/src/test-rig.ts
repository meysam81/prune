// Test-only: a fake sync server holding one board, a "browser" device that made it, and the
// MCP device on the same kit. Never import from the server's own code.
import { ApiError, type RequestFn } from "../../src/lib/api";
import type { Bytes } from "../../src/sync/crypto/bytes";
import { createFakeServer } from "../../src/sync/engine/fake-api";
import { attach } from "../../src/sync/engine/rig";
import { fakeTimers, newDevice, seedDevice, testSecret } from "../../src/sync/engine/test-support";
import { createDevice } from "./device";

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
  return { server, browser, tab, keys, device, lines, lose, before };
}
