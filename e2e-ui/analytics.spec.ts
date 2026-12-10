// Visit statistics in a build with PUBLIC_POSTHOG_KEY and PUBLIC_POSTHOG_HOST (scripts/e2e-ui.sh
// sets both). The host is answered here, in the page: nothing leaves the machine.
import { gunzipSync } from "node:zlib";
import { expect, test as base, type Page } from "@playwright/test";
import { SCHEMA_VERSION } from "../src/board/lib/model";
import { API } from "./mock";

const HOST = "http://127.0.0.1:18082";
const SITE = "http://localhost:14323";
const SECRET = "secret-task-title";
const STAMP = "2026-12-01T09:00:00.000Z";

interface Seen {
  /** Every decoded request body sent to the analytics host. */
  bodies: string[];
  events: { event: string; properties: Record<string, unknown> }[];
  /** Origins of every request the page made. */
  origins: Set<string>;
  errors: string[];
}

function decode(buf: Buffer | null): string {
  if (!buf) return "";
  try {
    return gunzipSync(buf).toString("utf8");
  } catch {
    return buf.toString("utf8");
  }
}

const test = base.extend<{ seen: Seen }>({
  seen: [
    async ({ context }, use) => {
      const seen: Seen = { bodies: [], events: [], origins: new Set(), errors: [] };
      await context.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
        Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => undefined });
      });
      context.on("request", (r) => seen.origins.add(new URL(r.url()).origin));
      context.on("console", (m) => m.type() === "error" && seen.errors.push(m.text()));
      context.on("weberror", (e) => seen.errors.push(String(e.error())));
      await context.route(`${API}/**`, (route) => route.abort());
      await context.route(`${HOST}/**`, async (route) => {
        const body = decode(route.request().postDataBuffer());
        seen.bodies.push(route.request().url() + "\n" + body);
        try {
          const parsed: unknown = JSON.parse(body);
          // One event, a list of events, or `{ batch: [...] }`.
          const batch = (parsed as { batch?: unknown }).batch ?? parsed;
          seen.events.push(...(Array.isArray(batch) ? batch : [batch]));
        } catch {
          // Not an event batch.
        }
        await route.fulfill({
          status: 200,
          headers: {
            "access-control-allow-origin": SITE,
            "access-control-allow-credentials": "true",
          },
          json: { status: 1 },
        });
      });
      await use(seen);
    },
    { auto: true },
  ],
});

// PostHog drops events from an automated browser (its user agent, `navigator.webdriver`): the
// tests look like a visitor's browser instead.
test.use({
  userAgent:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
});

const pageviews = (seen: Seen) => seen.events.filter((e) => e.event === "$pageview");

async function storageKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...document.cookie.split(";").filter(Boolean),
    ...Object.keys(localStorage),
    ...Object.keys(sessionStorage),
  ]);
}

for (const path of ["/", "/app/", "/privacy/", "/terms/"]) {
  test(`${path} sends one cookieless pageview and stores nothing`, async ({ page, seen }) => {
    await page.goto(path);
    await expect
      .poll(() => pageviews(seen).length, { timeout: 15_000, message: seen.bodies.join("\n") })
      .toBe(1);
    const view = pageviews(seen)[0]!;
    expect(view.properties.$cookieless_mode).toBe(true);
    expect(view.properties.$pathname).toBe(path);
    expect((await storageKeys(page)).filter((k) => /ph_|posthog/i.test(k))).toEqual([]);
    expect(await page.evaluate(() => document.cookie)).toBe("");
    expect([...seen.origins].filter((o) => ![SITE, HOST, API].includes(o))).toEqual([]);
    expect(seen.errors.filter((e) => !e.includes(API) && !e.includes("ERR_FAILED"))).toEqual([]);
  });
}

test("no task text and no click reaches the analytics host", async ({ page, seen }) => {
  await page.goto("/app/");
  await page.evaluate(
    (json) => localStorage.setItem("prune:board", json),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      projects: [
        { id: "inbox", name: "Inbox", createdAt: STAMP, updatedAt: STAMP, deletedAt: null },
      ],
      purged: [],
      tasks: [
        {
          id: "6f1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c11",
          projectId: "inbox",
          title: SECRET,
          body: "",
          priority: null,
          status: "todo",
          createdAt: STAMP,
          updatedAt: STAMP,
          startedAt: null,
          completedAt: null,
          deletedAt: null,
          due: null,
        },
      ],
    }),
  );
  await page.reload();
  await page.getByText(SECRET).first().click();
  await page.goto("/privacy/");
  await expect.poll(() => pageviews(seen).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(seen.bodies.join("\n")).not.toContain(SECRET);
  const names = new Set(seen.events.map((e) => e.event));
  expect(
    [...names].filter((n) => !["$pageview", "$pageleave", "$web_vitals"].includes(n)),
    JSON.stringify(seen.events.filter((e) => e.event === "$set")),
  ).toEqual([]);
});

test("the page works when the analytics host is unreachable", async ({ page, context, seen }) => {
  await context.unroute(`${HOST}/**`);
  await context.route(`${HOST}/**`, (route) => route.abort("blockedbyclient"));
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Sync", exact: true })).toBeVisible();
  expect(seen.errors.filter((e) => !e.includes("ERR_") && !e.includes(API))).toEqual([]);
});
