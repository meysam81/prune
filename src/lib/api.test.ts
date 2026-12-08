import { afterEach, expect, test, vi } from "vitest";
import { ApiError, createRequest } from "./api";

const request = createRequest("https://api.example.com");

const bodies: string[] = [];

function stub(res: Response | Error) {
  const fetchMock = vi.fn(async (req: Request) => {
    bodies.push(await req.clone().text());
    if (res instanceof Error) throw res;
    return res;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sent(fetchMock: ReturnType<typeof stub>): Request {
  return (fetchMock.mock.calls[0] as unknown as [Request])[0];
}

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

afterEach(() => {
  vi.unstubAllGlobals();
  bodies.length = 0;
});

test("sends credentials and returns the ETag", async () => {
  const f = stub(Response.json({ ok: true }, { headers: { ETag: '"3"' } }));
  const out = await request<{ ok: boolean }>("GET", "/blob");
  expect(sent(f).url).toBe("https://api.example.com/api/v1/blob");
  expect(sent(f).credentials).toBe("include");
  expect(out).toEqual({ status: 200, data: { ok: true }, etag: '"3"' });
});

test("a POST without a body sends {}", async () => {
  const f = stub(Response.json({}));
  await request("POST", "/session/refresh");
  expect(sent(f).headers.get("content-type")).toContain("application/json");
  expect(bodies).toEqual(["{}"]);
});

test("the code comes from the body", async () => {
  stub(Response.json({ code: "reauth", message: "x" }, { status: 403 }));
  const err = await failure(request("PUT", "/blob", { json: {} }));
  expect([err.status, err.code]).toEqual([403, "reauth"]);
});

test("429 carries Retry-After", async () => {
  stub(Response.json({ code: "rate_limited" }, { status: 429, headers: { "Retry-After": "7" } }));
  const err = await failure(request("POST", "/x"));
  expect([err.code, err.retryAfter]).toEqual(["rate_limited", 7]);
});

test("a non-JSON 502 is unknown", async () => {
  stub(new Response("<html>bad gateway</html>", { status: 502 }));
  const err = await failure(request("GET", "/blob"));
  expect([err.status, err.code, err.retryAfter]).toEqual([502, "unknown", null]);
});

test("405 keeps method_not_allowed", async () => {
  stub(Response.json({ code: "method_not_allowed" }, { status: 405 }));
  expect((await failure(request("DELETE", "/blob"))).code).toBe("method_not_allowed");
});

test("a fetch TypeError is a network error", async () => {
  stub(new TypeError("Failed to fetch"));
  const err = await failure(request("GET", "/blob"));
  expect([err.status, err.code]).toEqual([0, "network"]);
});

test("304 resolves without data", async () => {
  stub(new Response(null, { status: 304, headers: { ETag: '"4"' } }));
  expect(await request("GET", "/blob", { headers: { "If-None-Match": '"4"' } })).toEqual({
    status: 304,
    data: undefined,
    etag: '"4"',
  });
});

test("a 2xx with a non-JSON body is an ApiError", async () => {
  stub(new Response("<html>ok</html>", { status: 200 }));
  const err = await failure(request("GET", "/blob"));
  expect([err.status, err.code]).toEqual([200, "unknown"]);
});

test("a failed body read is a network error", async () => {
  const res = new Response("x", { status: 200 });
  vi.spyOn(res, "text").mockRejectedValue(new TypeError("terminated"));
  stub(res);
  const err = await failure(request("GET", "/blob"));
  expect([err.status, err.code]).toEqual([0, "network"]);
});
