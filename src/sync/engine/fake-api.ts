// A fake of spec 6 for the engine's tests: it parses the Authorization header as strictly as
// the server does, checks the clock window, verifies signatures, and answers as `request()` does.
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
  failNext(n: number, kind: FailKind, retryAfter?: number | null): void;
  omitConflictBoard(on: boolean): void;
  board(boardId: string): Envelope | undefined;
  log: { method: string; baseVer?: number }[];
}

const AUTH =
  /^Prune-Sig id=([0-9A-HJKMNP-TV-Z]{26}), t=(\d+), d=([A-Za-z0-9_-]{43}), sig=([A-Za-z0-9_-]{86})(?:, k=([A-Za-z0-9_-]{43}))?$/;

export function createFakeServer(opts: { now?: () => number } = {}): FakeServer {
  const real = opts.now ?? Date.now;
  const rows = new Map<string, Row>();
  const spent = new Set<string>();
  let skew = 0;
  let omit = false;
  let fails: { n: number; kind: FailKind; retryAfter: number | null } = {
    n: 0,
    kind: "network",
    retryAfter: null,
  };
  const log: FakeServer["log"] = [];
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
    if (fails.n > 0) {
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
      const etag = `"${row!.env.ver}"`;
      return init.headers?.["If-None-Match"] === etag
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
    if (
      typeof req.baseVer !== "number" ||
      !env ||
      env.v !== 1 ||
      !Number.isSafeInteger(env.ver) ||
      env.ver < 1
    )
      throw err(400, "invalid");
    log.push({ method, baseVer: req.baseVer });
    const conflict = () =>
      new ApiError(
        409,
        "conflict",
        {
          code: "conflict",
          message: "conflict",
          ...(omit || !row ? {} : { board: structuredClone(row.env) }),
        },
        null,
        date(),
      );
    if (row) {
      if (row.env.ver !== req.baseVer || env.ver <= req.baseVer) throw conflict();
      row.env = structuredClone(env);
      return ok(200, { ver: env.ver } as T);
    }
    if (req.baseVer !== 0) throw err(400, "invalid");
    if (typeof req.altcha !== "string" || req.altcha === "" || spent.has(req.altcha))
      throw err(400, "altcha");
    spent.add(req.altcha);
    rows.set(id, { key: pub, env: structuredClone(env) });
    return ok(201, { ver: env.ver } as T);
  };

  return {
    request,
    setSkew: (ms) => void (skew = ms),
    rollback: (id, env) => void (rows.get(id)!.env = structuredClone(env)),
    drop: (id) => void rows.delete(id),
    failNext: (n, kind, retryAfter = 2) => void (fails = { n, kind, retryAfter }),
    omitConflictBoard: (on) => void (omit = on),
    board: (id) => rows.get(id)?.env,
    log,
  };
}
