import ky from "ky";
import { apiBase } from "../build-env";
import { config } from "../config";

const API_CODES = [
  "invalid",
  "altcha",
  "unauthorized",
  "clock_skew",
  "not_found",
  "method_not_allowed",
  "conflict",
  "too_large",
  "unsupported_media_type",
  "rate_limited",
  "unavailable",
  "full",
] as const;

export type ApiCode = (typeof API_CODES)[number];
type ErrorCode = ApiCode | "network" | "unreadable";

export class ApiError extends Error {
  status: number;
  code: ErrorCode;
  body: unknown;
  retryAfter: number | null;
  date: string | null;

  constructor(
    status: number,
    code: ErrorCode,
    body: unknown = null,
    retryAfter: number | null = null,
    date: string | null = null,
  ) {
    super(`API ${code} (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
    this.date = date;
  }
}

export interface RequestInit {
  /** The exact bytes the signer hashed. Never ky's `json` option. */
  body?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxBytes?: number;
  timeoutMs?: number;
}

export interface ApiResult<T> {
  status: number;
  data: T | undefined;
  etag: string | null;
  date: string | null;
}

export type RequestFn = <T>(
  method: "GET" | "PUT" | "DELETE",
  path: string,
  init?: RequestInit,
) => Promise<ApiResult<T>>;

// These sizes and times are this client's own limits; the server does not dictate them. A board envelope is at
// most 524,304 bytes (about 699 KB as base64) and a 409 carries one inside JSON.
const DEFAULT_MAX_BYTES = 64 * 1024;
export const BOARD_MAX_RESPONSE = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_RETRY_AFTER_S = 3600;
const PATH = /^\/(?!\/)[A-Za-z0-9/_-]*$/;

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function codeOf(body: unknown): ApiCode | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" && (API_CODES as readonly string[]).includes(code)
    ? (code as ApiCode)
    : null;
}

function retryAfterOf(res: Response): number | null {
  const raw = res.headers.get("retry-after")?.trim();
  if (!raw) return null;
  let seconds: number;
  if (/^\d+$/.test(raw)) {
    seconds = Number(raw);
  } else {
    const at = Date.parse(raw);
    if (Number.isNaN(at)) return null;
    const dateHeader = Date.parse(res.headers.get("date") ?? "");
    seconds = Math.ceil((at - (Number.isNaN(dateHeader) ? Date.now() : dateHeader)) / 1000);
  }
  return Math.min(Math.max(seconds, 0), MAX_RETRY_AFTER_S);
}

class Overflow extends Error {}

async function readBounded(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Overflow();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * Every failure is an ApiError, except an AbortError from the caller's own signal, which is
 * rethrown so callers can tell a cancel from a failure. No retries: the engine decides.
 */
export function createRequest(base: string | null, deps?: { fetch?: typeof fetch }): RequestFn {
  const client = ky.create({
    prefix: `${base ?? ""}/api/v1`,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    retry: 0,
    timeout: false,
    throwHttpErrors: false,
    ...(deps?.fetch ? { fetch: deps.fetch } : {}),
  });

  return async function request<T>(
    method: "GET" | "PUT" | "DELETE",
    path: string,
    init: RequestInit = {},
  ): Promise<ApiResult<T>> {
    if (!PATH.test(path)) throw new TypeError("request: invalid path");
    if (base === null) throw new ApiError(0, "network");
    if (init.signal?.aborted) throw abortError();

    const controller = new AbortController();
    const onCallerAbort = () => controller.abort();
    init.signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const headers: Record<string, string> = { ...init.headers };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    let text: string;
    try {
      res = await client(path.slice(1), {
        method,
        headers,
        signal: controller.signal,
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      const date = res.headers.get("date");
      if (res.status === 304 || res.status === 204) {
        return { status: res.status, data: undefined, etag: res.headers.get("etag"), date };
      }
      try {
        text = await readBounded(res, init.maxBytes ?? DEFAULT_MAX_BYTES);
      } catch (err) {
        if (err instanceof Overflow) throw new ApiError(res.status, "unreadable", null, null, date);
        throw err;
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (init.signal?.aborted) throw abortError();
      throw new ApiError(0, "network");
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener("abort", onCallerAbort);
    }

    const date = res.headers.get("date");
    const etag = res.headers.get("etag");
    let parsed: unknown;
    let parseOk = true;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parseOk = false;
    }
    if (res.status >= 200 && res.status < 300) {
      if (!parseOk) throw new ApiError(res.status, "unreadable", null, null, date);
      return { status: res.status, data: parsed as T | undefined, etag, date };
    }
    const code = parseOk ? codeOf(parsed) : null;
    if (code === null) {
      throw new ApiError(res.status, "unreadable", text.slice(0, 512), null, date);
    }
    throw new ApiError(res.status, code, parsed, retryAfterOf(res), date);
  };
}

export const request: RequestFn = createRequest(apiBase(config.api));
