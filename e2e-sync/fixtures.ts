import { createHash } from "node:crypto";
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Request,
} from "@playwright/test";

export { expect };

import { API, SITE } from "./ports";

export { API, SITE };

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

// The create limit is 5 an hour per address, and the API lives for the whole run: every test, and
// every repeat and retry of it, appears from addresses of its own (the test API trusts the loopback
// peer as a proxy and reads X-Forwarded-For). The address is a hash of the test's identity, so
// nothing depends on a fresh limiter or on the order tests run in.
const issued = new Map<string, number>();
export function nextIp(): string {
  const info = test.info();
  const identity = [info.testId, info.project.name, info.repeatEachIndex, info.retry].join("|");
  const n = (issued.get(identity) ?? 0) + 1;
  issued.set(identity, n);
  const h = createHash("sha256").update(`${identity}|${n}`).digest();
  // 10.x.y.z: 24 bits, never .0 or .255 in the last octet.
  return `10.${h[0]}.${h[1]}.${1 + (h[2]! % 254)}`;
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

/**
 * WebKit reports a fetch that a navigation cut off as "Fetch API cannot load <url> due to access
 * control checks", at a moment of its own choosing (under load, seconds after the reload). Ignored only
 * on the WebKit project, only for a fetch to our API, and only within 10 s of a main-frame navigation
 * or reload (the tests start every one of them); anything else still fails.
 */
const CUT_WINDOW_MS = 10_000;
function cutByNavigation(text: string, lastNavigation: number): boolean {
  return (
    test.info().project.name === "webkit" &&
    text.startsWith(`Fetch API cannot load ${API}/`) &&
    text.endsWith(" due to access control checks.") &&
    Date.now() - lastNavigation < CUT_WINDOW_MS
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
  let lastNavigation = 0;
  context.on("console", (msg) => {
    const text = msg.text();
    if (
      msg.type() === "error" &&
      !expectedApiNoise(msg) &&
      !knownWebKitNoise(text) &&
      !cutByNavigation(text, lastNavigation)
    )
      guard.errors.push(text);
  });
  context.on("weberror", (err) => {
    const text = String(err.error());
    if (!cutByNavigation(text, lastNavigation)) guard.errors.push(text);
  });
  context.on("request", (req: Request) => {
    if (req.isNavigationRequest() && req.frame().parentFrame() === null)
      lastNavigation = Date.now();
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
