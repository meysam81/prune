import ky, { HTTPError } from "ky";
import { apiBase } from "../build-env";
import { config } from "../config";

const API_CODES = [
  "invalid",
  "altcha",
  "unauthorized",
  "signin_failed",
  "reauth",
  "forbidden",
  "not_found",
  "conflict",
  "keys_changed",
  "passkey_limit",
  "too_large",
  "unsupported_media_type",
  "rate_limited",
  "unavailable",
  "method_not_allowed",
] as const;

export type ApiCode = (typeof API_CODES)[number];

export class ApiError extends Error {
  status: number;
  code: ApiCode | "network" | "unknown";
  body: unknown;
  retryAfter: number | null;

  constructor(
    status: number,
    code: ApiCode | "network" | "unknown",
    body: unknown,
    retryAfter: number | null,
  ) {
    super(`API ${code} (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

export type RequestInit = {
  json?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export type ApiResult<T> = { status: number; data: T | undefined; etag: string | null };

function codeOf(body: unknown): ApiCode | "unknown" {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "unknown";
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" && (API_CODES as readonly string[]).includes(code)
    ? (code as ApiCode)
    : "unknown";
}

function retryAfterOf(res: Response): number | null {
  const raw = res.headers.get("retry-after");
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  return Number(raw);
}

/**
 * Every failure is an ApiError, except an AbortError from the caller's own signal,
 * which is rethrown as is so callers can tell a cancel from a failure.
 */
export function createRequest(apiUrl: string | null) {
  const client = ky.create({
    prefix: `${apiUrl ?? ""}/api/v1`,
    credentials: "include",
    retry: 0,
    timeout: 20_000,
    throwHttpErrors: (status) => status !== 304,
  });

  return async function request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    init: RequestInit = {},
  ): Promise<ApiResult<T>> {
    if (apiUrl === null) throw new ApiError(0, "network", null, null);
    const json = init.json ?? (method === "GET" ? undefined : {});
    let res: Response;
    try {
      res = await client(path.replace(/^\//, ""), {
        method,
        headers: init.headers,
        signal: init.signal,
        ...(json === undefined ? {} : { json }),
      });
    } catch (err) {
      if (err instanceof HTTPError) {
        // ky v2 has already read the body into `data`; it is a string for non-JSON bodies.
        throw new ApiError(
          err.response.status,
          codeOf(err.data),
          err.data,
          retryAfterOf(err.response),
        );
      }
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      throw new ApiError(0, "network", null, null);
    }
    const etag = res.headers.get("etag");
    if (res.status === 304) return { status: 304, data: undefined, etag };
    let text: string;
    try {
      text = await res.text();
    } catch {
      throw new ApiError(0, "network", null, null);
    }
    if (!text) return { status: res.status, data: undefined, etag };
    try {
      return { status: res.status, data: JSON.parse(text) as T, etag };
    } catch {
      throw new ApiError(res.status, "unknown", text, null);
    }
  };
}

export const request = createRequest(apiBase(config.api));
