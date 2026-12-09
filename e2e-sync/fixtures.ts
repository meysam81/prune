import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Request,
} from "@playwright/test";

export { expect };

export const SITE = "http://localhost:14322";
export const API = "http://127.0.0.1:18080";

/** One answered call to the API. */
export interface ApiCall {
  method: string;
  path: string;
  status: number;
  /** The request's If-None-Match, when it carried one. */
  inm: string | null;
  /** The answer's Retry-After, when it had one. */
  retryAfter: string | null;
  /** Whether the answer carried a Date (the client learns its clock offset from it). */
  hasDate: boolean;
}

/** A browser profile of one test: its context, the address it appears from, what it said to the API. */
export interface Device {
  context: BrowserContext;
  ip: string;
  calls: ApiCall[];
  /** Requests that never got an answer (aborted by the test, or no network). */
  failed: string[];
  /** Calls to `/api/v1/board` of this method. */
  board(method: "GET" | "PUT" | "DELETE"): ApiCall[];
}

// The create limit is 5 an hour per address: every test appears from its own address (the test API
// trusts the loopback peer as a proxy and reads X-Forwarded-For). The base is random so a worker
// restart cannot reuse an address inside one API run.
const base1 = Math.floor(Math.random() * 200) + 20;
const base2 = Math.floor(Math.random() * 250);
let counter = 0;
export function nextIp(): string {
  counter += 1;
  return `10.${base1}.${(base2 + (counter >> 8)) & 255}.${counter & 255 || 255}`;
}

/** An error the API's expected 4xx answers make the browser log; every other error stays fatal. */
function expectedApiNoise(msg: { text(): string; location(): { url: string } }): boolean {
  return msg.text().startsWith("Failed to load resource") && msg.location().url.startsWith(API);
}

/**
 * FINDING F2 (not caused by sync: the default build does the same): WebKit logs two "Refused to apply
 * a stylesheet" CSP errors on every load of /app/. Ignored for the WebKit project only, so that the
 * spec can say something about sync; any other error still fails it.
 */
function knownWebKitNoise(text: string): boolean {
  return (
    test.info().project.name === "webkit" &&
    text.startsWith("Refused to apply a stylesheet because")
  );
}

interface Guard {
  calls: ApiCall[];
  errors: string[];
  origins: Set<string>;
}

async function wire(context: BrowserContext, ip: string, guard: Guard): Promise<Device> {
  const calls: ApiCall[] = [];
  const failed: string[] = [];
  context.on("requestfailed", (req) => {
    if (req.url().startsWith(API)) failed.push(`${req.method()} ${new URL(req.url()).pathname}`);
  });
  await context.route(`${API}/**`, (route) =>
    route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": ip } }),
  );
  context.on("console", (msg) => {
    if (msg.type() === "error" && !expectedApiNoise(msg) && !knownWebKitNoise(msg.text()))
      guard.errors.push(msg.text());
  });
  context.on("weberror", (err) => guard.errors.push(String(err.error())));
  context.on("request", (req: Request) => {
    const u = new URL(req.url());
    if (u.protocol === "http:" || u.protocol === "https:") guard.origins.add(u.origin);
  });
  context.on("response", (res) => {
    const u = new URL(res.url());
    if (u.origin !== API) return;
    calls.push({
      method: res.request().method(),
      path: u.pathname + u.search,
      status: res.status(),
      inm: res.request().headers()["if-none-match"] ?? null,
      retryAfter: res.headers()["retry-after"] ?? null,
      hasDate: Boolean(res.headers()["date"]),
    });
    guard.calls.push(calls[calls.length - 1]!);
  });
  const board = (method: string) =>
    calls.filter((c) => c.method === method && c.path === "/api/v1/board");
  return { context, ip, calls, failed, board };
}

interface Fixtures {
  ip: string;
  guard: Guard;
  /** A second (third...) browser profile with fresh storage; closed after the test. */
  newDevice: (o?: { ip?: string; options?: BrowserContextOptions }) => Promise<Device>;
  /** The default context of the test, as a device. */
  device: Device;
  consoleAndOrigins: void;
}

export const test = base.extend<Fixtures>({
  ip: async ({ baseURL }, use) => {
    void baseURL;
    await use(nextIp());
  },
  guard: async ({ baseURL }, use) => {
    void baseURL;
    await use({ calls: [], errors: [], origins: new Set() });
  },
  device: async ({ context, ip, guard }, use) => use(await wire(context, ip, guard)),
  newDevice: async ({ browser, ip, guard }, use) => {
    const opened: BrowserContext[] = [];
    await use(async (o) => {
      const context = await (browser as Browser).newContext({
        baseURL: SITE,
        ...o?.options,
      });
      opened.push(context);
      return wire(context, o?.ip ?? ip, guard);
    });
    await Promise.all(opened.map((c) => c.close()));
  },
  consoleAndOrigins: [
    async ({ guard, device }, use) => {
      void device;
      await use();
      expect(guard.errors).toEqual([]);
      // The page talks to the site and the local API, nothing else.
      // Every answer of the real server carries a Date, whatever its status (304 and 204 too).
      expect(guard.calls.filter((c) => !c.hasDate)).toEqual([]);
      expect([...guard.origins].filter((o) => o !== API && o !== SITE)).toEqual([]);
    },
    { auto: true },
  ],
});
