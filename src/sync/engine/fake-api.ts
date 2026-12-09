// A fake of spec 6 for the engine's tests: it parses the Authorization header as strictly as
// the server does, checks the clock window, verifies signatures, validates the envelope and
// `baseVer`, and answers as `request()` does. It leaves out what the end-to-end tests against
// the real API cover: 415, 405, query strings, body size, the byte budget, the transfer gate,
// the per-IP create limit and the board count.
import { ApiError, type ApiResult, type RequestFn } from "../../lib/api";
import { b64u, isId, unb64u, utf8, type Bytes } from "../crypto/bytes";
import type { Envelope } from "../crypto/envelope";
import { signedMessage } from "../crypto/sign";

type FailKind = "network" | "html" | "unavailable" | "full" | "rate";
interface Row {
  key: Bytes;
  env: Envelope;
}
export interface FakeServer {
  request: RequestFn;
  /** The device clock runs `ms` ahead of the server's. */
  setSkew(ms: number): void;
  rollback(boardId: string, env: Envelope): void;
  drop(boardId: string): void;
  /** The next `n` requests (of `method` when given) fail as `kind`; `retryAfter` defaults to 2. */
  failNext(
    n: number,
    kind: FailKind,
    retryAfter?: number | null,
    method?: "GET" | "PUT" | "DELETE",
  ): void;
  /** A create that loses a race to an existing board answers 409 without the board. */
  omitConflictBoard(on: boolean): void;
  /** The next update finds its row gone after the signature check: 404. */
  vanishOnNextUpdate(): void;
  /** The next create loses a race to a board under another key: 409 without board, then 401. */
  raceNextCreateWithOtherKey(): void;
  board(boardId: string): Envelope | undefined;
  log: { method: string; baseVer?: number }[];
  /** Every GET that was answered: the validator it carried and the status it got. */
  gets: { ifNoneMatch: string | null; status: 200 | 304 }[];
}

const MAX_PADDED = 512 * 1024;

/** The bytes of canonical unpadded base64url, or null for anything else. */
function canonical(s: unknown): Uint8Array | null {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bytes = unb64u(s);
    return b64u(bytes) === s ? bytes : null;
  } catch {
    return null;
  }
}

const AUTH =
  /^Prune-Sig id=([0-9A-HJKMNP-TV-Z]{26}), t=(\d+), d=([A-Za-z0-9_-]{43}), sig=([A-Za-z0-9_-]{86})(?:, k=([A-Za-z0-9_-]{43}))?$/;

export function createFakeServer(opts: { now?: () => number } = {}): FakeServer {
  const real = opts.now ?? Date.now;
  const rows = new Map<string, Row>();
  const spent = new Set<string>();
  let skew = 0;
  let omit = false;
  let vanish = false;
  let raceOtherKey = false;
  let fails: {
    n: number;
    kind: FailKind;
    retryAfter: number | null;
    method: string | null;
  } = { n: 0, kind: "network", retryAfter: null, method: null };
  const log: FakeServer["log"] = [];
  const gets: FakeServer["gets"] = [];
  const serverNow = () => real() - skew;
  const date = () => new Date(serverNow()).toUTCString();
  const err = (
    status: number,
    code: ConstructorParameters<typeof ApiError>[1],
    retryAfter: number | null = null,
  ) => new ApiError(status, code, { code, message: code }, retryAfter, date());
  const ok = <T>(status: number, data?: T, etag: string | null = null): ApiResult<T> => ({
    status,
    data,
    etag,
    date: date(),
  });

  const request: RequestFn = async <T>(
    method: "GET" | "PUT" | "DELETE",
    path: string,
    init: { body?: string; headers?: Record<string, string> } = {},
  ) => {
    if (fails.n > 0 && (fails.method === null || fails.method === method)) {
      fails.n--;
      const { kind, retryAfter } = fails;
      if (kind === "network") throw new ApiError(0, "network");
      if (kind === "html") throw new ApiError(200, "unreadable", null, null, date());
      if (kind === "full") throw err(507, "full");
      throw err(
        kind === "rate" ? 429 : 503,
        kind === "rate" ? "rate_limited" : "unavailable",
        retryAfter,
      );
    }
    if (path !== "/board") throw err(404, "not_found");
    const m = AUTH.exec(init.headers?.Authorization ?? "");
    if (!m) throw err(400, "invalid");
    const [, id, t, d, sig, k] = m as unknown as [
      string,
      string,
      string,
      string,
      string,
      string | undefined,
    ];
    if (!isId(id)) throw err(400, "invalid");
    if (Math.abs(serverNow() / 1000 - Number(t)) > 120) throw err(401, "clock_skew");
    const row = rows.get(id);
    if (!row && method !== "PUT") throw err(404, "not_found");
    if (!row && k === undefined) throw err(400, "invalid");
    const pub = row ? row.key : unb64u(k!);
    const key = await crypto.subtle.importKey("raw", pub, "Ed25519", false, ["verify"]);
    const good = await crypto.subtle.verify(
      "Ed25519",
      key,
      unb64u(sig),
      signedMessage(method, id, Number(t), unb64u(d)),
    );
    if (!good) throw err(401, "unauthorized");
    const body = init.body ?? "";
    if (b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(body)))) !== d)
      throw err(400, "invalid");

    if (method === "GET") {
      log.push({ method });
      const etag = `"${row!.env.ver}.${row!.env.n}"`;
      const sent = init.headers?.["If-None-Match"] ?? null;
      gets.push({ ifNoneMatch: sent, status: sent === etag ? 304 : 200 });
      return sent === etag
        ? ok<T>(304, undefined, etag)
        : ok(200, structuredClone(row!.env) as T, etag);
    }
    if (method === "DELETE") {
      log.push({ method });
      rows.delete(id);
      return ok<T>(204);
    }
    let req: { baseVer?: unknown; envelope?: Envelope; altcha?: unknown };
    try {
      req = JSON.parse(body);
    } catch {
      throw err(400, "invalid");
    }
    const env = req.envelope;
    if (!Number.isSafeInteger(req.baseVer) || (req.baseVer as number) < 0)
      throw err(400, "invalid");
    const baseVer = req.baseVer as number;
    if (!env || env.v !== 1 || !Number.isSafeInteger(env.ver) || env.ver < 1)
      throw err(400, "invalid");
    const n = canonical(env.n);
    const ct = canonical(env.ct);
    if (n === null || n.length !== 12 || ct === null || ct.length < 16) throw err(400, "invalid");
    if (ct.length > MAX_PADDED + 16) throw err(413, "too_large");
    log.push({ method, baseVer });
    const conflict = () =>
      new ApiError(
        409,
        "conflict",
        {
          code: "conflict",
          message: "conflict",
          ...(!row || (omit && baseVer === 0) ? {} : { board: structuredClone(row.env) }),
        },
        null,
        date(),
      );
    if (row && vanish && baseVer > 0) {
      vanish = false;
      rows.delete(id);
      throw err(404, "not_found");
    }
    if (row) {
      if (row.env.ver !== baseVer || env.ver <= baseVer) throw conflict();
      row.env = structuredClone(env);
      return ok(200, { ver: env.ver } as T);
    }
    if (baseVer !== 0) throw err(400, "invalid");
    if (typeof req.altcha !== "string" || req.altcha === "" || spent.has(req.altcha))
      throw err(400, "altcha");
    spent.add(req.altcha);
    if (raceOtherKey) {
      raceOtherKey = false;
      const other = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
      const raw = new Uint8Array(await crypto.subtle.exportKey("raw", other.publicKey));
      rows.set(id, { key: raw, env: structuredClone(env) });
      throw new ApiError(409, "conflict", { code: "conflict", message: "conflict" }, null, date());
    }
    rows.set(id, { key: pub, env: structuredClone(env) });
    return ok(201, { ver: env.ver } as T);
  };

  return {
    request,
    setSkew: (ms) => void (skew = ms),
    rollback: (id, env) => void (rows.get(id)!.env = structuredClone(env)),
    drop: (id) => void rows.delete(id),
    failNext: (n, kind, retryAfter = 2, method) =>
      void (fails = { n, kind, retryAfter, method: method ?? null }),
    omitConflictBoard: (on) => void (omit = on),
    vanishOnNextUpdate: () => void (vanish = true),
    raceNextCreateWithOtherKey: () => void (raceOtherKey = true),
    board: (id) => rows.get(id)?.env,
    log,
    gets,
  };
}
