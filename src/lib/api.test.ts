import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError, BOARD_MAX_RESPONSE, createRequest } from "./api";

type Seen = {
  method?: string;
  url?: string;
  headers: IncomingMessage["headers"];
  body: Uint8Array;
};
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
let server: Server;
let base: string;
let seen: Seen[];
let handler: (req: IncomingMessage, res: ServerResponse) => void;

beforeEach(async () => {
  seen = [];
  handler = (_req, res) => res.writeHead(200, { "content-type": "application/json" }).end("{}");
  server = createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: concat(chunks),
      });
      handler(req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const json = (
  res: ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
) =>
  res.writeHead(status, { "content-type": "application/json", ...extra }).end(JSON.stringify(body));

const fail = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error("expected a rejection");
};

test("requests are credential-less, no-store, no-referrer, no-redirect under /api/v1", async () => {
  const spy = vi.fn(async (_req: Request) => new Response("{}", { status: 200 }));
  const request = createRequest(base, { fetch: spy as unknown as typeof fetch });
  await request("GET", "/board");
  const req = spy.mock.calls[0]![0];
  expect(req.url).toBe(`${base}/api/v1/board`);
  expect(req.credentials).toBe("omit");
  expect(req.redirect).toBe("error");
  expect(req.cache).toBe("no-store");
  expect(req.referrerPolicy).toBe("no-referrer");
});

test("a null base fails as network without any fetch; an empty base is relative", async () => {
  const spy = vi.fn(async (_req: Request) => new Response("{}", { status: 200 }));
  const off = createRequest(null, { fetch: spy as unknown as typeof fetch });
  expect((await fail(off("GET", "/board"))).code).toBe("network");
  expect(spy).not.toHaveBeenCalled();
  // Node cannot build a Request from a relative URL; a browser resolves it against the page.
  const NativeRequest = Request;
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: globalThis.RequestInit) {
        super(
          typeof input === "string" && input.startsWith("/")
            ? `https://app.example${input}`
            : input,
          init,
        );
      }
    },
  );
  try {
    const same = createRequest("", { fetch: spy as unknown as typeof fetch });
    await same("GET", "/board");
    expect(new URL(spy.mock.calls[0]![0].url, "https://app.example/").pathname).toBe(
      "/api/v1/board",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a body that stalls after the headers fails as network within the deadline", async () => {
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"a"');
  };
  const started = Date.now();
  const err = await fail(createRequest(base)("GET", "/board", { timeoutMs: 300 }));
  expect(err.code).toBe("network");
  expect(Date.now() - started).toBeLessThan(2000);
});

test("a response over maxBytes is unreadable and the connection is cut", async () => {
  let written = 0;
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    const chunk = new Uint8Array(64 * 1024).fill(0x61);
    const pump = () => {
      if (res.destroyed || written >= 5 * 1024 * 1024) return;
      written += chunk.length;
      res.write(chunk);
      setTimeout(pump, 1);
    };
    pump();
  };
  const err = await fail(createRequest(base)("GET", "/board", { maxBytes: 1024 }));
  expect(err.code).toBe("unreadable");
  await new Promise((r) => setTimeout(r, 100));
  expect(written).toBeLessThan(5 * 1024 * 1024);
});

test("a PUT whose connection is reset reaches the server exactly once", async () => {
  handler = (_req, res) => res.destroy();
  const err = await fail(createRequest(base)("PUT", "/board", { body: "{}" }));
  expect(err.code).toBe("network");
  expect(seen).toHaveLength(1);
});

test("a PUT answered 500 reaches the server exactly once", async () => {
  handler = (_req, res) => json(res, 500, { code: "unavailable", message: "x" });
  const err = await fail(createRequest(base)("PUT", "/board", { body: "{}" }));
  expect(err.code).toBe("unavailable");
  expect(seen).toHaveLength(1);
});

test.each([
  ["7", 7],
  ["99999", 3600],
  ["garbage", null],
  ["Thu, 01 Jan 2026 00:00:30 GMT", 30],
  ["Wed, 31 Dec 2025 23:59:00 GMT", 0],
])("Retry-After %s gives %s", async (value, want) => {
  handler = (_req, res) =>
    json(
      res,
      429,
      { code: "rate_limited", message: "x" },
      {
        "retry-after": value,
        date: "Thu, 01 Jan 2026 00:00:00 GMT",
      },
    );
  expect((await fail(createRequest(base)("GET", "/board"))).retryAfter).toBe(want);
});

test("a 409 keeps its board and the Date header", async () => {
  const board = { v: 1, ver: 3, n: "x", ct: "y" };
  handler = (_req, res) =>
    json(
      res,
      409,
      { code: "conflict", message: "m", board },
      { date: "Thu, 01 Jan 2026 00:00:00 GMT" },
    );
  const err = await fail(
    createRequest(base)("PUT", "/board", { body: "{}", maxBytes: BOARD_MAX_RESPONSE }),
  );
  expect(err.status).toBe(409);
  expect(err.code).toBe("conflict");
  expect((err.body as { board: { ver: number } }).board.ver).toBe(3);
  expect(err.date).toBe("Thu, 01 Jan 2026 00:00:00 GMT");
});

test.each([
  ["html 502", 502, "text/html", "<html>bad gateway</html>"],
  ["html 200", 200, "text/html", "<html>hi</html>"],
  ["truncated json 200", 200, "application/json", '{"a":'],
  ["text 404", 404, "text/plain", "not found"],
  ["unknown code", 400, "application/json", '{"code":"mystery","message":"x"}'],
])("%s is unreadable", async (_n, status, type, body) => {
  handler = (_req, res) => res.writeHead(status, { "content-type": type }).end(body);
  expect((await fail(createRequest(base)("GET", "/board"))).code).toBe("unreadable");
});

test.each([
  [404, "not_found"],
  [405, "method_not_allowed"],
  [500, "unavailable"],
])("JSON %s keeps its code %s", async (status, code) => {
  handler = (_req, res) => json(res, status, { code, message: "x" });
  expect((await fail(createRequest(base)("GET", "/board"))).code).toBe(code);
});

test("304 and 204 resolve without data; 200 carries date and etag", async () => {
  const request = createRequest(base);
  handler = (_req, res) => res.writeHead(304, { etag: '"e"' }).end();
  expect(await request("GET", "/board")).toMatchObject({
    status: 304,
    data: undefined,
    etag: '"e"',
  });
  handler = (_req, res) => res.writeHead(204).end();
  expect(await request("DELETE", "/board")).toMatchObject({ status: 204, data: undefined });
  handler = (_req, res) => json(res, 200, { ok: 1 }, { date: "Thu, 01 Jan 2026 00:00:00 GMT" });
  expect(await request("GET", "/board")).toMatchObject({
    status: 200,
    data: { ok: 1 },
    date: "Thu, 01 Jan 2026 00:00:00 GMT",
  });
});

test("a body reaches the server byte for byte; GET and DELETE send none", async () => {
  const request = createRequest(base);
  const body = '{"t":"é"}';
  await request("PUT", "/board", { body });
  await request("DELETE", "/board");
  await request("GET", "/board");
  expect(new TextDecoder().decode(seen[0]!.body)).toBe(body);
  expect(seen[0]!.headers["content-type"]).toBe("application/json");
  for (const s of seen.slice(1)) {
    expect(s.body.length).toBe(0);
    expect(s.headers["content-type"]).toBeUndefined();
  }
});

test.each(["http://evil.example/x", "//x", "/../x", "x", "/a?b=1"])(
  "path %s is refused before any call",
  async (path) => {
    const spy = vi.fn();
    const request = createRequest(base, { fetch: spy as unknown as typeof fetch });
    await expect(request("GET", path)).rejects.toBeInstanceOf(TypeError);
    expect(spy).not.toHaveBeenCalled();
  },
);

test("/board and /altcha/challenge are valid paths", async () => {
  const request = createRequest(base);
  await request("GET", "/board");
  await request("GET", "/altcha/challenge");
  expect(seen.map((s) => s.url)).toEqual(["/api/v1/board", "/api/v1/altcha/challenge"]);
});

test("a caller abort rejects with AbortError, not ApiError", async () => {
  handler = () => undefined;
  const ctl = new AbortController();
  const p = createRequest(base)("GET", "/board", { signal: ctl.signal });
  setTimeout(() => ctl.abort(), 50);
  const err = await fail(p);
  expect(err).toBeInstanceOf(DOMException);
  expect(err.name).toBe("AbortError");
});
