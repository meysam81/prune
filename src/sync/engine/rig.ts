// Test-only: a device, a fake server and an engine wired together. Never import from app code.
import { ApiError, type RequestFn } from "../../lib/api";
import type { BoardKeys } from "../crypto/keys";
import type { AltchaJob } from "../altcha/client";
import { createEngine } from "./engine";
import { createFakeServer, type FakeServer } from "./fake-api";
import { createBoardTransport } from "./transport";
import { fakeTimers, newDevice, seedDevice, testSecret, type Device } from "./test-support";
import type { BoardPort, SyncNotice, SyncStatus } from "./types";

export interface BareRig {
  dev: Device;
  server: FakeServer;
  engine: ReturnType<typeof createEngine>;
  timers: ReturnType<typeof fakeTimers>;
  notices: SyncNotice[];
  statuses: SyncStatus[];
  seen: { method: string; status: number }[];
  puts(): number;
}

export interface RigOptions {
  server?: FakeServer;
  dev?: Device;
  create?: boolean;
  secret?: number;
  port?: (dev: Device) => BoardPort;
  /** Runs before every request reaches the server. */
  before?: (method: string) => Promise<void> | void;
  /** Runs after the server answered a request (the response is then lost if it throws). */
  after?: (method: string) => Promise<void> | void;
  altcha?: () => AltchaJob;
  /** Whether the page is visible; default true. */
  visible?: () => boolean;
}

export async function rig(o: RigOptions = {}): Promise<Rig> {
  const server = o.server ?? createFakeServer();
  const dev = o.dev ?? newDevice();
  const secret = await testSecret(o.secret ?? 0);
  const { keys } = await seedDevice(dev, server, secret, { create: o.create ?? true });
  return attach(dev, server, keys, o);
}

export function attachBare(dev: Device, server: FakeServer, o: RigOptions = {}): BareRig {
  const timers = fakeTimers();
  const notices: SyncNotice[] = [];
  const statuses: SyncStatus[] = [];
  const seen: Rig["seen"] = [];
  const request: RequestFn = async <T>(
    method: "GET" | "PUT" | "DELETE",
    path: string,
    init?: Parameters<RequestFn>[2],
  ) => {
    await o.before?.(method);
    try {
      const r = await server.request<T>(method, path, init);
      seen.push({ method, status: r.status });
      await o.after?.(method);
      return r;
    } catch (e) {
      seen.push({ method, status: e instanceof ApiError ? e.status : 0 });
      throw e;
    }
  };
  const engine = createEngine({
    store: dev.store,
    kv: dev.kv,
    clock: dev.clock,
    port: o.port ? o.port(dev) : dev.port,
    lock: dev.lock,
    transport: (k) => createBoardTransport({ request, clock: dev.clock, keys: k }),
    altcha:
      o.altcha ??
      (() => {
        throw new Error("no ALTCHA in these tests");
      }),
    notify: (n) => notices.push(n),
    isVisible: o.visible ?? (() => true),
    timers,
  });
  engine.subscribe((s) => statuses.push(s));
  const putsBefore = server.log.filter((l) => l.method === "PUT").length;
  return {
    dev,
    server,
    engine,
    timers,
    notices,
    statuses,
    seen,
    puts: () => server.log.filter((l) => l.method === "PUT").length - putsBefore,
  };
}

export interface Rig extends BareRig {
  keys: BoardKeys;
}

export function attach(dev: Device, server: FakeServer, keys: BoardKeys, o: RigOptions = {}): Rig {
  return { ...attachBare(dev, server, o), keys };
}

/** A device that has never synced, on a fresh or given server. */
export function bareRig(o: RigOptions = {}): BareRig {
  return attachBare(o.dev ?? newDevice(), o.server ?? createFakeServer(), o);
}

let jobs = 0;
/** An ALTCHA job whose proofs are always fresh strings, as the fake server wants. */
export const okJob = (): AltchaJob => ({
  result: async () => `payload-${++jobs}`,
  renew: async () => `renewed-${++jobs}`,
  cancel() {},
});
