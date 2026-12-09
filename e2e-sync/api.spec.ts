import { expect, test as base } from "@playwright/test";
import { API, SITE, nextIp } from "./fixtures";
import {
  authorization,
  call,
  createBoard,
  envelope,
  holdUploadSlots,
  newKey,
  proof,
  put,
} from "./raw";

// The browser client cannot send these (`request()` fixes the method, the headers and refuses a query
// string), so they go straight at the real server. Each is a difference from the fake API that the
// engine tests use; the ones a browser can reach are in sync.spec.ts.
const test = base.extend<{ ip: string }>({
  ip: async ({ baseURL }, use) => {
    void baseURL;
    await use(nextIp());
  },
});

const board = `${API}/api/v1/board`;
const hasDate = (r: { headers(): Record<string, string> }) =>
  expect(r.headers()["date"]).toBeTruthy();

test("415: a PUT that is not JSON is refused once the caller proved a key", async ({
  request,
  ip,
}) => {
  const body = Buffer.from("{}");
  const k = newKey();
  const res = await request.put(board, {
    headers: {
      "x-forwarded-for": ip,
      "content-type": "text/plain",
      authorization: authorization(k, "PUT", body, { withKey: true }),
    },
    data: body,
  });
  expect(res.status()).toBe(415);
  expect((await res.json()).code).toBe("unsupported_media_type");
  hasDate(res);
});

test("405 carries Allow, and 400 is the answer to any query string", async ({ request, ip }) => {
  const h = { "x-forwarded-for": ip };
  const post = await request.post(board, { headers: h });
  expect(post.status()).toBe(405);
  expect(post.headers()["allow"]).toMatch(/GET/);
  expect(post.headers()["allow"]).toMatch(/PUT/);
  expect(post.headers()["allow"]).toMatch(/DELETE/);
  hasDate(post);
  const k = newKey();
  const q = await request.get(`${board}?x=1`, {
    headers: { ...h, authorization: authorization(k, "GET", Buffer.alloc(0)) },
  });
  expect(q.status()).toBe(400);
  expect((await q.json()).code).toBe("invalid");
  hasDate(q);
});

test("413: a declared body over the cap is refused before anything else", async ({
  request,
  ip,
}) => {
  const res = await request.put(board, {
    headers: { "x-forwarded-for": ip, "content-type": "application/json" },
    data: Buffer.alloc(768 * 1024 + 1, 0x20),
  });
  expect(res.status()).toBe(413);
  expect((await res.json()).code).toBe("too_large");
  hasDate(res);
});

test("the header grammar is strict: padded base64, a leading zero in t, a stray space", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const body = Buffer.alloc(0);
  const good = authorization(k, "GET", body);
  const bad = [
    good.replace(/d=([A-Za-z0-9_-]{43})/, "d=$1="), // padded
    authorization(k, "GET", body, { t: "0" + String(Math.floor(Date.now() / 1000)) }),
    good.replace(", t=", ",  t="),
    good.replace("Prune-Sig", "prune-sig"),
  ];
  for (const authorizationHeader of bad) {
    const res = await request.get(board, {
      headers: { "x-forwarded-for": ip, authorization: authorizationHeader },
    });
    expect(res.status(), authorizationHeader).toBe(400);
    expect((await res.json()).code).toBe("invalid");
  }
});

test("an unknown board is a JSON 404 (the client reads that as gone, never as offline)", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const res = await request.get(board, {
    headers: { "x-forwarded-for": ip, authorization: authorization(k, "GET", Buffer.alloc(0)) },
  });
  expect(res.status()).toBe(404);
  expect(res.headers()["content-type"]).toContain("application/json");
  expect((await res.json()).code).toBe("not_found");
  hasDate(res);
});

test("a clock off by more than two minutes is 401 clock_skew with a Date to correct by", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const t = String(Math.floor(Date.now() / 1000) - 3600);
  const res = await request.get(board, {
    headers: {
      "x-forwarded-for": ip,
      authorization: authorization(k, "GET", Buffer.alloc(0), { t }),
    },
  });
  expect(res.status()).toBe(401);
  expect((await res.json()).code).toBe("clock_skew");
  const server = Date.parse(res.headers()["date"]!);
  expect(Math.abs(server - Date.now())).toBeLessThan(5_000);
});

test("every create attempt is charged, and the limit answers before the key is checked", async ({
  request,
  ip,
}) => {
  // Five attempts the server refuses for their content type each spend one of the five hourly tokens.
  for (let i = 0; i < 5; i++) {
    const body = Buffer.from("{}");
    const res = await request.put(board, {
      headers: {
        "x-forwarded-for": ip,
        "content-type": "text/plain",
        authorization: authorization(newKey(), "PUT", body, { withKey: true }),
      },
      data: body,
    });
    expect(res.status()).toBe(415);
  }
  // The sixth has no key at all: on a fresh budget that is a 400, here the limit comes first.
  const k = newKey();
  const sixth = await request.put(board, {
    headers: {
      "x-forwarded-for": ip,
      "content-type": "application/json",
      authorization: authorization(k, "PUT", Buffer.from("{}")),
    },
    data: "{}",
  });
  expect(sixth.status()).toBe(429);
  expect((await sixth.json()).code).toBe("rate_limited");
  expect(Number(sixth.headers()["retry-after"])).toBeGreaterThan(0);
  hasDate(sixth);
  // Another address has its own budget: the same request is a 400 there.
  const other = await request.put(board, {
    headers: {
      "x-forwarded-for": nextIp(),
      "content-type": "application/json",
      authorization: authorization(k, "PUT", Buffer.from("{}")),
    },
    data: "{}",
  });
  expect(other.status()).toBe(400);
});

test("a third concurrent slow upload from one address is 503 with Retry-After 1; another address is served", async ({
  request,
  ip,
}) => {
  // A PUT body that is still arriving holds an upload slot (2 per address, 32 on the instance);
  // the transfer slots are taken only once the body is in.
  const releases = await holdUploadSlots(ip);
  try {
    const body = Buffer.from("{}");
    const put = (from: string) =>
      request.put(board, {
        headers: {
          "x-forwarded-for": from,
          "content-type": "application/json",
          authorization: authorization(newKey(), "PUT", body, { withKey: true }),
        },
        data: body,
      });
    const third = await put(ip);
    expect(third.status()).toBe(503);
    expect(third.headers()["retry-after"]).toBe("1");
    expect((await third.json()).code).toBe("unavailable");
    hasDate(third);
    // Another address has its own upload slots: its (empty) body is read and refused as invalid, not as busy.
    expect((await put(nextIp())).status()).toBe(400);
    // Reads are not held up by uploads: a GET from the busy address is answered (unknown board: 404).
    const get = await request.get(board, {
      headers: {
        "x-forwarded-for": ip,
        authorization: authorization(newKey(), "GET", Buffer.alloc(0)),
      },
    });
    expect(get.status()).toBe(404);
  } finally {
    for (const r of releases) r();
  }
});

test("CORS: the site's origin is allowed with the headers the client sends, any other is not", async ({
  request,
}) => {
  const preflight = (origin: string) =>
    request.fetch(board, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "PUT",
        "access-control-request-headers": "authorization,content-type,if-none-match",
      },
    });
  const ok = await preflight(SITE);
  expect(ok.status()).toBe(204);
  expect(ok.headers()["access-control-allow-origin"]).toBe(SITE);
  expect(ok.headers()["access-control-allow-headers"]).toMatch(
    /Authorization.*Content-Type.*If-None-Match/i,
  );
  const no = await preflight("https://example.invalid");
  expect(no.headers()["access-control-allow-origin"]).toBeUndefined();
});

// Signatures: the server is the only judge of them, so the browser can never send a wrong one.
const flip = (header: string): string =>
  header.replace(/sig=([A-Za-z0-9_-]{86})/, (_, sig: string) => {
    const raw = Buffer.from(sig, "base64url");
    raw[0] = raw[0]! ^ 0xff;
    return `sig=${raw.toString("base64url")}`;
  });

test("a create-shaped PUT with an altered signature is 401 and creates nothing", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const body = Buffer.from(
    JSON.stringify({ baseVer: 0, envelope: { v: 1, ...envelope(1) }, altcha: "x" }),
  );
  const res = await request.put(board, {
    headers: {
      "x-forwarded-for": ip,
      "content-type": "application/json",
      authorization: flip(authorization(k, "PUT", body, { withKey: true })),
    },
    data: body,
  });
  expect(res.status()).toBe(401);
  expect((await res.json()).code).toBe("unauthorized");
  hasDate(res);
  expect((await call(request, ip, "GET", k)).status()).toBe(404);
});

test("a GET and a DELETE signed by another key are 401 and change nothing", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const created = await createBoard(request, ip, k);
  expect(created.res.status()).toBe(201);
  const other = { ...newKey(), id: k.id }; // the right board id, somebody else's key
  for (const method of ["GET", "DELETE"] as const) {
    const res = await call(request, ip, method, other);
    expect(res.status(), method).toBe(401);
    expect((await res.json()).code).toBe("unauthorized");
  }
  const own = await call(request, ip, "GET", k);
  expect(own.status()).toBe(200);
  expect((await own.json()).n).toBe(created.envelope.n);
});

test("an update signed over another body's digest is refused and changes nothing", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const created = await createBoard(request, ip, k);
  expect(created.res.status()).toBe(201);
  const sent = { baseVer: 1, envelope: { v: 1, ...envelope(2) } };
  const signedFor = { baseVer: 1, envelope: { v: 1, ...envelope(2) } };
  const res = await put(request, ip, k, sent, { digestOf: signedFor });
  expect(res.status()).toBe(400);
  expect((await res.json()).code).toBe("invalid");
  const own = await call(request, ip, "GET", k);
  expect((await own.json()).ver).toBe(1);
});

test("a create-shaped PUT on an existing board is 409 with the board", async ({ request, ip }) => {
  const k = newKey();
  const created = await createBoard(request, ip, k);
  expect(created.res.status()).toBe(201);
  const again = await put(
    request,
    ip,
    k,
    { baseVer: 0, envelope: { v: 1, ...envelope(1) }, altcha: await proof(request, ip) },
    { withKey: true },
  );
  expect(again.status()).toBe(409);
  const body = await again.json();
  expect(body.code).toBe("conflict");
  expect(body.board).toEqual({ v: 1, ver: 1, ...pick(created.envelope) });
});

const pick = (e: { n: string; ct: string }) => ({ n: e.n, ct: e.ct });

test("a ciphertext over the cap is 413 even when the declared length is within it", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const res = await put(
    request,
    ip,
    k,
    { baseVer: 0, envelope: { v: 1, ...envelope(1, 512 * 1024 + 17) }, altcha: "x" },
    { withKey: true },
  );
  expect(res.status()).toBe(413);
  expect((await res.json()).code).toBe("too_large");
  hasDate(res);
});

test("sig and k are strict too: padding, wrong length, wrong alphabet", async ({ request, ip }) => {
  const k = newKey();
  const good = authorization(k, "PUT", Buffer.from("{}"), { withKey: true });
  const bad = [
    good.replace(/sig=([A-Za-z0-9_-]{86})/, "sig=$1="), // padded
    good.replace(/sig=([A-Za-z0-9_-]{86})/, (_, v: string) => `sig=${v.slice(0, 85)}`), // short
    good.replace(/sig=([A-Za-z0-9_-]{86})/, (_, v: string) => `sig=+${v.slice(1)}`), // standard alphabet
    good.replace(/, k=([A-Za-z0-9_-]{43})/, ", k=$1="),
    good.replace(/, k=([A-Za-z0-9_-]{43})/, (_, v: string) => `, k=${v.slice(0, 42)}`),
  ];
  for (const header of bad) {
    const res = await request.put(board, {
      headers: { "x-forwarded-for": ip, "content-type": "application/json", authorization: header },
      data: Buffer.from("{}"),
    });
    expect(res.status(), header).toBe(400);
    expect((await res.json()).code).toBe("invalid");
  }
});

test("a forged or tampered proof of work is refused and nothing is created", async ({
  request,
  ip,
}) => {
  const k = newKey();
  const attempt = (altcha: string) =>
    put(
      request,
      ip,
      k,
      { baseVer: 0, envelope: { v: 1, ...envelope(1) }, altcha },
      { withKey: true },
    );
  const garbage = await attempt(
    Buffer.from(JSON.stringify({ challenge: {}, solution: {} })).toString("base64"),
  );
  expect(garbage.status()).toBe(400);
  expect((await garbage.json()).code).toBe("altcha");
  // A real proof with its solution changed: the key no longer matches the counter.
  const real = JSON.parse(Buffer.from(await proof(request, ip), "base64").toString());
  real.solution.counter += 1;
  const tampered = await attempt(Buffer.from(JSON.stringify(real)).toString("base64"));
  expect(tampered.status()).toBe(400);
  expect((await tampered.json()).code).toBe("altcha");
  expect((await call(request, ip, "GET", k)).status()).toBe(404);
});
