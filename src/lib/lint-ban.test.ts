import { ESLint } from "eslint";
import { expect, test } from "vitest";

const eslint = new ESLint();
const messages = async (code: string, filePath = "src/probe.ts") =>
  (await eslint.lintText(code, { filePath }))[0]!.messages.filter((m) => m.severity === 2);

// Each case loads the whole config and its plugins.
const SLOW = 60_000;

test.each([
  'fetch("/x")',
  'window.fetch("/x")',
  'globalThis["fetch"]("/x")',
  '(self as any).fetch("/x")',
  "new XMLHttpRequest()",
  'navigator.sendBeacon("/x")',
  'new WebSocket("wss://x")',
  'new EventSource("/x")',
  'new Request("/x")',
  'import ky from "ky"',
  'import ky from "ky/distribution/index.js"',
  'import("./x")',
])(
  "%s is refused under src/",
  async (code) => {
    expect((await messages(code)).length).toBeGreaterThan(0);
  },
  SLOW,
);

test(
  "request() itself may use fetch",
  async () => {
    expect(await messages('fetch("/x")', "src/lib/api.ts")).toEqual([]);
  },
  SLOW,
);

test(
  "the update check may fetch its own page, and nothing else is lifted for it",
  async () => {
    const file = "src/board/lib/update.ts";
    expect(await messages('fetch("/x")', file)).toEqual([]);
    for (const code of [
      'window.fetch("/x")',
      'globalThis.fetch("/x")',
      'self.fetch("/x")',
      'new Request("/x")',
      'navigator.sendBeacon("/x")',
      'import("./x")',
      "new XMLHttpRequest()",
      'new WebSocket("wss://x")',
      'new EventSource("/x")',
      'import ky from "ky"',
    ]) {
      expect((await messages(code, file)).length, code).toBeGreaterThan(0);
    }
  },
  SLOW,
);

test(
  "Headers, Response types and URL are allowed",
  async () => {
    const code =
      'export const f = (r: Response, h: Headers) => new URL("https://x").host + r.status + h.get("a");';
    expect(await messages(code)).toEqual([]);
  },
  SLOW,
);

test(
  "the bans hold under mcp/ too",
  async () => {
    expect((await messages('fetch("/x")', "mcp/src/probe.ts")).length).toBeGreaterThan(0);
    expect((await messages('import ky from "ky"', "mcp/src/probe.ts")).length).toBeGreaterThan(0);
  },
  SLOW,
);
