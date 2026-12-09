import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { connect } from "node:net";
import type { APIRequestContext } from "@playwright/test";
import { API, API_PORT } from "./ports";
import { deriveBoardKeys } from "../src/sync/crypto/keys";
import { formatKit, newKitSecret } from "../src/sync/crypto/kit";
import { sealBoard } from "../src/sync/crypto/envelope";
import { signRequest } from "../src/sync/crypto/sign";
import type { BoardDoc } from "../src/board/lib/model";
import { solveAltcha, type AltchaChallenge } from "../src/sync/altcha/solve";

// A signer of the test's own for the calls the browser client cannot make: the server only checks
// signatures (spec 6.1), it never decrypts, so any key makes a board.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const b64u = (b: Buffer): string => b.toString("base64url");

function crockford(id: Buffer): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of id) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

/** A board key of the test's own: the server never decrypts, it only checks signatures. */
export function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    id: crockford(randomBytes(16)),
    priv: createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" })),
    pub: Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url"),
  };
}

export type Key = ReturnType<typeof newKey>;

export function authorization(
  key: Key,
  method: string,
  body: Buffer,
  o: { withKey?: boolean; t?: string } = {},
) {
  const t = o.t ?? String(Math.floor(Date.now() / 1000));
  const d = createHash("sha256").update(body).digest();
  const msg = Buffer.concat([Buffer.from(`prune/v1/req\0${method}\0${key.id}\0${t}\0`), d]);
  const sig = sign(null, msg, key.priv);
  let h = `Prune-Sig id=${key.id}, t=${t}, d=${b64u(d)}, sig=${b64u(sig)}`;
  if (o.withKey) h += `, k=${b64u(key.pub)}`;
  return h;
}

/**
 * Holds both upload slots of one address (two signed PUT bodies that never finish arriving) and returns the
 * functions that free them. Each hold is a create attempt: it spends one of the address's five tokens.
 * `Expect: 100-continue` makes the server answer "100 Continue" when the handler first reads the body,
 * which is after it took the upload slot: that interim answer is the proof the slot is held.
 */
export async function holdUploadSlots(ip: string): Promise<Array<() => void>> {
  const hold = (): Promise<() => void> =>
    new Promise((resolve, reject) => {
      const body = Buffer.alloc(1000, 0x20);
      const s = connect(API_PORT, "127.0.0.1");
      const fail = (e: Error) => reject(e);
      s.on("error", fail);
      s.setTimeout(10_000, () => fail(new Error("the server never took the upload slot")));
      s.on("data", (chunk) => {
        if (chunk.toString("latin1").startsWith("HTTP/1.1 100")) {
          s.setTimeout(0);
          s.off("error", fail);
          s.on("error", () => undefined);
          s.write(body.subarray(0, 10)); // the rest never comes: the slot stays taken
          resolve(() => s.destroy());
        } else fail(new Error(`unexpected answer: ${chunk.toString("latin1").slice(0, 60)}`));
      });
      s.on("connect", () =>
        s.write(
          [
            "PUT /api/v1/board HTTP/1.1",
            `Host: 127.0.0.1:${API_PORT}`,
            `X-Forwarded-For: ${ip}`,
            "Content-Type: application/json",
            "Expect: 100-continue",
            `Content-Length: ${body.length}`,
            `Authorization: ${authorization(newKey(), "PUT", body, { withKey: true })}`,
            "",
            "",
          ].join("\r\n"),
        ),
      );
    });
  return [await hold(), await hold()];
}

const board = `${API}/api/v1/board`;

/** The proof of work the real server asks for, solved with the client's own solver. */
export async function proof(request: APIRequestContext, ip: string): Promise<string> {
  const res = await request.get(`${API}/api/v1/altcha/challenge`, {
    headers: { "x-forwarded-for": ip },
  });
  const solved = await solveAltcha((await res.json()) as AltchaChallenge);
  if (solved === null) throw new Error("the solve was cancelled");
  return solved;
}

export interface Sealed {
  ver: number;
  n: string;
  ct: string;
}

/** An envelope the server accepts: it never decrypts, so random bytes of the right shape will do. */
export function envelope(ver: number, ctBytes = 4096 + 16): Sealed {
  return { ver, n: b64u(randomBytes(12)), ct: b64u(randomBytes(ctBytes)) };
}

/** Sends a signed PUT. `digestOf` signs another body than the one sent. */
export function put(
  request: APIRequestContext,
  ip: string,
  key: Key,
  body: object | string,
  o: { withKey?: boolean; digestOf?: string | object; contentType?: string } = {},
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const signed =
    o.digestOf === undefined
      ? text
      : typeof o.digestOf === "string"
        ? o.digestOf
        : JSON.stringify(o.digestOf);
  return request.put(board, {
    headers: {
      "x-forwarded-for": ip,
      "content-type": o.contentType ?? "application/json",
      authorization: authorization(key, "PUT", Buffer.from(signed), { withKey: o.withKey }),
    },
    data: Buffer.from(text),
  });
}

export function call(request: APIRequestContext, ip: string, method: "GET" | "DELETE", key: Key) {
  return request.fetch(board, {
    method,
    headers: { "x-forwarded-for": ip, authorization: authorization(key, method, Buffer.alloc(0)) },
  });
}

/** Creates a board under `key` (one create token of `ip`). */
export async function createBoard(request: APIRequestContext, ip: string, key: Key, ver = 1) {
  const e = envelope(ver);
  const res = await put(
    request,
    ip,
    key,
    { baseVer: 0, envelope: { v: 1, ...e }, altcha: await proof(request, ip) },
    { withKey: true },
  );
  return { res, envelope: e };
}

/**
 * Seals `doc` (any shape: this is how an older document gets onto the server) with the product's own
 * crypto and creates the board for a fresh Recovery Kit; returns the kit to join with.
 */
export async function putSealedBoard(
  request: APIRequestContext,
  ip: string,
  doc: unknown,
): Promise<string> {
  const secret = await newKitSecret();
  const keys = await deriveBoardKeys(secret);
  const envelope = await sealBoard({
    doc: doc as BoardDoc,
    dek: keys.dek,
    boardId: keys.boardId,
    ver: 1,
  });
  const body = JSON.stringify({ baseVer: 0, envelope, altcha: await proof(request, ip) });
  const res = await request.put(board, {
    headers: {
      "x-forwarded-for": ip,
      "content-type": "application/json",
      authorization: await signRequest({
        method: "PUT",
        boardId: keys.boardId,
        t: Math.floor(Date.now() / 1000),
        signKey: keys.signKey,
        body,
        publicKey: keys.publicKey,
      }),
    },
    data: Buffer.from(body),
  });
  if (res.status() !== 201) throw new Error(`the create answered ${res.status()}`);
  return formatKit(secret);
}
