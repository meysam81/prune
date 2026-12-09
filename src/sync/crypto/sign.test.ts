import { describe, test, expect } from "vitest";
import { b64u, fromHex, toHex, unb64u, utf8 } from "./bytes";
import { deriveBoardKeys, ed25519FromSeed } from "./keys";
import { signRequest, signedMessage, type Method } from "./sign";
import { seq } from "./test-helpers";
import vectors from "./vectors.json";

const S = vectors.signature;
const HEADER =
  /^Prune-Sig id=[0-9A-HJKMNP-TV-Z]{26}, t=[0-9]+, d=[A-Za-z0-9_-]{43}, sig=[A-Za-z0-9_-]{86}(, k=[A-Za-z0-9_-]{43})?$/;

const keys = deriveBoardKeys(seq(16));
const base = async () => {
  const k = await keys;
  return { method: "PUT" as Method, boardId: k.boardId, signKey: k.signKey, t: 1796700000 };
};
const sha256 = async (b: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const field = (header: string, name: string) =>
  new RegExp(`[ ,]${name}=([A-Za-z0-9_-]+)`).exec(header)![1];

describe("signRequest header", () => {
  test("has the Prune-Sig shape; k only with a public key", async () => {
    const p = await base();
    const plain = await signRequest({ ...p, body: "{}" });
    expect(plain).toMatch(HEADER);
    expect(plain).not.toContain("k=");
    const publicKey = (await keys).publicKey;
    const create = await signRequest({ ...p, body: "{}", publicKey });
    expect(create).toMatch(HEADER);
    expect(field(create, "k")).toBe(b64u(publicKey));
    expect(create.startsWith(plain.split(", sig=")[0])).toBe(true);
  });

  test("a string body and the same bytes give the same d; an empty body hashes the empty string", async () => {
    const p = await base();
    const a = await signRequest({ ...p, body: '{"é":1}' });
    const b = await signRequest({ ...p, body: utf8('{"é":1}') });
    expect(field(a, "d")).toBe(field(b, "d"));
    const empty = await signRequest({ ...p, method: "GET", body: "" });
    expect(unb64u(field(empty, "d"))).toEqual(await sha256(new Uint8Array(0)));
  });

  test("a bad t, method or board id throws RangeError", async () => {
    const p = await base();
    for (const t of [-1, 1.5, NaN, 2 ** 53]) {
      await expect(signRequest({ ...p, t, body: "" })).rejects.toThrow(RangeError);
    }
    await expect(signRequest({ ...p, method: "POST" as Method, body: "" })).rejects.toThrow(
      RangeError,
    );
    await expect(signRequest({ ...p, boardId: "abc", body: "" })).rejects.toThrow(RangeError);
  });
});

describe("the shared server/client vector (signatures are verified, never compared)", () => {
  const message = fromHex(S.messageHex);
  const publicKey = () =>
    crypto.subtle.importKey("raw", fromHex(S.publicKeyHex), "Ed25519", false, ["verify"]);

  test("the vector signs with the derivation kit's seed and id (a real client can produce no other)", () => {
    expect(S.seedHex).toBe(vectors.derivation.signSeedHex);
    expect(S.boardId).toBe(vectors.derivation.boardId);
    expect(S.publicKeyHex).toBe(vectors.derivation.publicKeyHex);
  });

  test("signedMessage and d match the vector", async () => {
    const d = await sha256(fromHex(S.bodyHex));
    expect(toHex(d)).toBe(S.dHex);
    expect(toHex(signedMessage("PUT", S.boardId, S.t, d))).toBe(S.messageHex);
  });

  test("the vector signature verifies; a flipped bit does not", async () => {
    const sig = fromHex(S.signatureHex);
    expect(await crypto.subtle.verify("Ed25519", await publicKey(), sig, message)).toBe(true);
    const bent = new Uint8Array(sig);
    bent[0] ^= 1;
    expect(await crypto.subtle.verify("Ed25519", await publicKey(), bent, message)).toBe(false);
  });

  test("a fresh signature with the vector seed verifies over the vector message", async () => {
    const { publicKey: pub, signKey } = await ed25519FromSeed(fromHex(S.seedHex));
    expect(toHex(pub)).toBe(S.publicKeyHex);
    const header = await signRequest({
      method: "PUT",
      boardId: S.boardId,
      signKey,
      t: S.t,
      body: utf8("{}"),
    });
    expect(field(header, "d")).toBe(b64u(fromHex(S.dHex)));
    const sig = unb64u(field(header, "sig"));
    expect(await crypto.subtle.verify("Ed25519", await publicKey(), sig, message)).toBe(true);
  });
});
