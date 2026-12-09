import { ApiError, BOARD_MAX_RESPONSE, type RequestFn } from "../../lib/api";
import type { Clock } from "../clock";
import type { Envelope } from "../crypto/envelope";
import { signRequest, type Method } from "../crypto/sign";
import type { StoredKeys } from "../store/types";

export type GetOutcome =
  { kind: "ok"; env: Envelope } | { kind: "notModified" } | { kind: "notFound" };
export type PutOutcome =
  { kind: "ok"; created: boolean } | { kind: "conflict"; board: Envelope | null };

export interface BoardTransport {
  /** `validator` is the `ver` and `n` of the envelope the caller already holds; it makes a `304` possible. */
  get(validator: { ver: number; n: string } | null): Promise<GetOutcome>;
  /** `baseVer` 0 is a create: it sends the public key. */
  put(p: { baseVer: number; envelope: Envelope; altcha?: string }): Promise<PutOutcome>;
  delete(): Promise<"deleted" | "notFound">;
}

/**
 * Signed calls to `/board`. Throws `ApiError` for everything the engine must decide on; a
 * `clock_skew` is retried once with the time corrected from the response's `Date`.
 */
export function createBoardTransport(p: {
  request: RequestFn;
  clock: Clock;
  keys: Pick<StoredKeys, "boardId" | "signKey" | "publicKey">;
}): BoardTransport {
  const { request, clock, keys } = p;

  async function once<T>(
    method: Method,
    body: string | undefined,
    headers: Record<string, string>,
    create: boolean,
  ) {
    const authorization = await signRequest({
      method,
      boardId: keys.boardId,
      signKey: keys.signKey,
      t: Math.floor(clock.now() / 1000),
      body: body ?? "",
      ...(create ? { publicKey: new Uint8Array(keys.publicKey) } : {}),
    });
    try {
      const res = await request<T>(method, "/board", {
        ...(body === undefined ? {} : { body }),
        headers: { Authorization: authorization, ...headers },
        maxBytes: BOARD_MAX_RESPONSE,
      });
      clock.learn(res.date);
      return res;
    } catch (err) {
      if (err instanceof ApiError) clock.learn(err.date);
      throw err;
    }
  }

  async function signed<T>(
    method: Method,
    body: string | undefined,
    headers: Record<string, string> = {},
    create = false,
  ) {
    try {
      return await once<T>(method, body, headers, create);
    } catch (err) {
      // A device more than a day off cannot be corrected, so a retry would fail the same way.
      if (!(err instanceof ApiError) || err.code !== "clock_skew" || clock.disagrees()) throw err;
      return once<T>(method, body, headers, create);
    }
  }

  const isNotFound = (err: unknown) => err instanceof ApiError && err.code === "not_found";

  return {
    async get(validator) {
      try {
        const res = await signed<Envelope>(
          "GET",
          undefined,
          validator === null ? {} : { "If-None-Match": `"${validator.ver}.${validator.n}"` },
        );
        if (res.status === 304) return { kind: "notModified" };
        if (res.data === undefined)
          throw new ApiError(res.status, "unreadable", null, null, res.date);
        return { kind: "ok", env: res.data };
      } catch (err) {
        if (isNotFound(err)) return { kind: "notFound" };
        throw err;
      }
    },
    async put(q) {
      const body = JSON.stringify({
        baseVer: q.baseVer,
        envelope: q.envelope,
        ...(q.altcha === undefined ? {} : { altcha: q.altcha }),
      });
      try {
        const res = await signed("PUT", body, {}, q.baseVer === 0);
        return { kind: "ok", created: res.status === 201 };
      } catch (err) {
        if (err instanceof ApiError && err.code === "conflict") {
          const board = (err.body as { board?: unknown } | null)?.board;
          return {
            kind: "conflict",
            board: typeof board === "object" && board !== null ? (board as Envelope) : null,
          };
        }
        throw err;
      }
    },
    async delete() {
      try {
        await signed("DELETE", undefined);
        return "deleted";
      } catch (err) {
        if (isNotFound(err)) return "notFound";
        throw err;
      }
    },
  };
}
