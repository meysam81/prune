// Request signing (spec 6.1): every request carries
//   Authorization: Prune-Sig id=<boardId>, t=<unix s>, d=<b64u>, sig=<b64u>[, k=<b64u>]
// over "prune/v1/req" 0x00 METHOD 0x00 boardId 0x00 decimal(t) 0x00 d, where d is the raw
// SHA-256 of the exact body bytes. `k` (the public key) travels only on a create.
import { b64u, isId, nulJoined, utf8, type Bytes } from "./bytes";

export type Method = "GET" | "PUT" | "DELETE";

const METHODS: readonly string[] = ["GET", "PUT", "DELETE"];

export function signedMessage(method: Method, boardId: string, t: number, d: Uint8Array): Bytes {
  return nulJoined("prune/v1/req", method, boardId, String(t), d);
}

export async function signRequest(p: {
  method: Method;
  boardId: string;
  signKey: CryptoKey;
  t: number;
  body: string | Uint8Array;
  publicKey?: Bytes;
}): Promise<string> {
  if (!METHODS.includes(p.method)) throw new RangeError("method is GET, PUT or DELETE");
  if (!isId(p.boardId)) throw new RangeError("not a board id");
  if (!Number.isSafeInteger(p.t) || p.t < 0) throw new RangeError("t is whole unix seconds");
  const bytes = typeof p.body === "string" ? utf8(p.body) : new Uint8Array(p.body);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const message = signedMessage(p.method, p.boardId, p.t, d);
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", p.signKey, message));
  const parts = [`id=${p.boardId}`, `t=${p.t}`, `d=${b64u(d)}`, `sig=${b64u(sig)}`];
  if (p.publicKey) parts.push(`k=${b64u(p.publicKey)}`);
  return `Prune-Sig ${parts.join(", ")}`;
}
