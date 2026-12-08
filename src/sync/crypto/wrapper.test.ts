import { describe, test, expect, vi, afterEach } from "vitest";
import { decodeBase64url } from "../../lib/webauthn";
import { b64u, fromHex, unb64u } from "./bytes";
import { makeKek, newDek, prfKek, type Kek } from "./keys";
import { unwrapDek, wrapDek, wrapperAad, wrapperSalt, type Wrapper } from "./wrapper";
import { failure, flipped, sameKey, seq } from "./test-helpers";

// The real decoder, wrapped so a test can prove a field was never decoded.
vi.mock("../../lib/webauthn", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/webauthn")>();
  return { ...real, decodeBase64url: vi.fn(real.decodeBase64url) };
});

const ACCOUNT = "0J8K4Z7XQ2M3R";
const KID = "Y1VMKYAGF4BYJE1J8N8V8HNX9W";
const ID = "000G40R40M30E209185GR38E1W";

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function recovery(): Promise<{ dek: CryptoKey; kek: Kek; w: Wrapper }> {
  const dek = await newDek();
  const kek = await makeKek(crypto.getRandomValues(new Uint8Array(32)));
  const w = await wrapDek({
    dek,
    kek,
    kind: "recovery",
    id: ID,
    accountId: ACCOUNT,
    kid: KID,
    kgen: 1,
  });
  return { dek, kek, w };
}

describe("round trips", () => {
  test("recovery: sizes, shape and the same key back, non-extractable", async () => {
    const { dek, kek, w } = await recovery();
    expect(w).toEqual({
      id: ID,
      kind: "recovery",
      kid: KID,
      kgen: 1,
      v: 1,
      n: w.n,
      ct: w.ct,
      kc: w.kc,
    });
    expect(unb64u(w.n)).toHaveLength(12);
    expect(unb64u(w.ct)).toHaveLength(48);
    expect(unb64u(w.kc)).toHaveLength(16);

    const back = await unwrapDek(w, kek, ACCOUNT);
    expect(back.extractable).toBe(false);
    expect(await sameKey(dek, back)).toBe(true);
    expect((await unwrapDek(w, kek, ACCOUNT, { extractable: true })).extractable).toBe(true);
  });

  test("prf: carries credentialId and the 32-byte salt its KEK came from", async () => {
    const dek = await newDek();
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const kek = await prfKek(crypto.getRandomValues(new Uint8Array(32)), salt);
    const w = await wrapDek({
      dek,
      kek,
      kind: "prf",
      id: ID,
      accountId: ACCOUNT,
      kid: KID,
      kgen: 3,
      credentialId: "Y3JlZC0x",
      salt,
    });
    expect(w.credentialId).toBe("Y3JlZC0x");
    expect(w.salt).toBe(b64u(salt));
    expect(unb64u(w.ct)).toHaveLength(48);
    expect(await sameKey(dek, await unwrapDek(w, kek, ACCOUNT))).toBe(true);
  });

  test("prf without credentialId or salt, or recovery with them, is refused", async () => {
    const dek = await newDek();
    const kek = await makeKek(seq(32));
    const base = { dek, kek, id: ID, accountId: ACCOUNT, kid: KID, kgen: 1 };
    await expect(wrapDek({ ...base, kind: "prf", salt: seq(32) })).rejects.toThrow(TypeError);
    await expect(
      wrapDek({ ...base, kind: "prf", credentialId: "x", salt: seq(31) }),
    ).rejects.toThrow();
    await expect(wrapDek({ ...base, kind: "recovery", salt: seq(32) })).rejects.toThrow(TypeError);
  });
});

describe("wrappers made by Go's crypto/aes, crypto/hkdf and crypto/hmac (cross-checked with Go)", () => {
  // DEK 80 81 … 9f, accountId 0J8K4Z7XQ2M3R, kid Y1VMKYAGF4BYJE1J8N8V8HNX9W.
  const dek = () => crypto.subtle.importKey("raw", seq(32, 0x80), "AES-GCM", false, ["encrypt"]);

  test("recovery wrapper under KEK_rk of the kit 00 01 … 0f", async () => {
    const kek = await makeKek(
      fromHex("4c2b5f430a3ecb0344b6c5c5d880a078da958a740227115c59e4cfbfb0a93662"),
    );
    const w: Wrapper = {
      id: ID,
      kind: "recovery",
      kid: KID,
      kgen: 1,
      v: 1,
      n: "EBESExQVFhcYGRob",
      ct: "Pphsni4zReL3z1Aawy-P1z9ZtgxH-Zvna5kpffQ_dKXuUoltw1091ncE93hxFB9W",
      kc: "QtFJXF3TGNFfOewqFyNEnA",
    };
    expect(await sameKey(await dek(), await unwrapDek(w, kek, ACCOUNT))).toBe(true);
  });

  test("prf wrapper under HKDF(prf output 50 … 6f, salt 70 … 8f, prune/v1/kek/prf)", async () => {
    const kek = await prfKek(seq(32, 0x50), seq(32, 0x70));
    const w: Wrapper = {
      id: "0G40R40M30E209185GR38E1WM0",
      kind: "prf",
      credentialId: "Y3JlZC0x",
      kid: KID,
      kgen: 2,
      v: 1,
      salt: b64u(seq(32, 0x70)),
      n: "ICEiIyQlJicoKSor",
      ct: "kdlCmw_3_BWhgXoyIAnN-c8yuvN8hCO65RGlN75WqRN367FAMvKRLs15UFx4DnCs",
      kc: "0RQM3mLaFwo5MM3T9tvIfA",
    };
    expect(await sameKey(await dek(), await unwrapDek(w, kek, ACCOUNT))).toBe(true);
  });

  test("the AAD layout of index 4.3", () => {
    expect(wrapperAad("A", "I", "prf", "K", 2)).toEqual(
      new Uint8Array([...new TextEncoder().encode("prune/v1/wrap\0A\0I\0prf\0K\0"), 0, 0, 0, 2]),
    );
  });
});

describe("refusals", () => {
  test.each([
    ["accountId", (w: Wrapper) => ({ w, account: "0J8K4Z7XQ2M3S" })],
    ["id", (w: Wrapper) => ({ w: { ...w, id: "000G40R40M30E209185GR38E20" }, account: ACCOUNT })],
    ["kind", (w: Wrapper) => ({ w: { ...w, kind: "prf" as const }, account: ACCOUNT })],
    ["kid", (w: Wrapper) => ({ w: { ...w, kid: "Y1VMKYAGF4BYJE1J8N8V8HNX90" }, account: ACCOUNT })],
    ["kgen", (w: Wrapper) => ({ w: { ...w, kgen: 2 }, account: ACCOUNT })],
  ])("another %s fails the key commitment", async (_, swap) => {
    const { kek, w } = await recovery();
    const s = swap(w);
    expect(await failure(unwrapDek(s.w, kek, s.account))).toBe("commit");
  });

  test("a flipped tag byte or kc byte fails the key commitment and is never decrypted", async () => {
    const { kek, w } = await recovery();
    const decrypt = vi.spyOn(crypto.subtle, "decrypt");
    const ct = unb64u(w.ct);
    const tag = { ...w, ct: b64u(flipped(ct, 40)) }; // bytes 32-47 are the GCM tag
    const kc = { ...w, kc: b64u(flipped(unb64u(w.kc), 0)) };
    expect(await failure(unwrapDek(tag, kek, ACCOUNT))).toBe("commit");
    expect(await failure(unwrapDek(kc, kek, ACCOUNT))).toBe("commit");
    expect(decrypt).not.toHaveBeenCalled();
  });

  test("a flipped byte of the encrypted DEK passes kc (it covers n, tag, aad) and fails decryption", async () => {
    const { kek, w } = await recovery();
    const body = { ...w, ct: b64u(flipped(unb64u(w.ct), 0)) };
    expect(await failure(unwrapDek(body, kek, ACCOUNT))).toBe("decrypt");
  });

  test("the wrong KEK fails the key commitment", async () => {
    const { w } = await recovery();
    const other = await makeKek(seq(32));
    expect(await failure(unwrapDek(w, other, ACCOUNT))).toBe("commit");
  });

  test.each([
    ["v 2", (w: Wrapper) => ({ ...w, v: 2 })],
    ["an unknown kind", (w: Wrapper) => ({ ...w, kind: "password" })],
    ["kgen 0", (w: Wrapper) => ({ ...w, kgen: 0 })],
    ["kgen 2^32", (w: Wrapper) => ({ ...w, kgen: 2 ** 32 })],
    ["an 11-byte nonce", (w: Wrapper) => ({ ...w, n: b64u(seq(11)) })],
    ["a 15-byte kc", (w: Wrapper) => ({ ...w, kc: b64u(seq(15)) })],
    ["a 47-byte ct", (w: Wrapper) => ({ ...w, ct: b64u(seq(47)) })],
    ["a 64-byte ct (a longer key)", (w: Wrapper) => ({ ...w, ct: b64u(seq(64)) })],
    ["not base64", (w: Wrapper) => ({ ...w, n: "!!!!" })],
    ["a NUL in an AAD field", (w: Wrapper) => ({ ...w, id: "A\0B" })],
  ])("%s is a format failure, checked before any HMAC or decryption", async (_, bend) => {
    const { kek, w } = await recovery();
    const sign = vi.spyOn(crypto.subtle, "sign");
    const decrypt = vi.spyOn(crypto.subtle, "decrypt");
    expect(await failure(unwrapDek(bend(w) as Wrapper, kek, ACCOUNT))).toBe("format");
    expect(sign).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
  });
});

describe("server-sized fields are capped before they are decoded", () => {
  test.each([
    ["n", 12],
    ["ct", 48],
    ["kc", 16],
  ] as const)("a %s one byte over fails as format, never decoded", async (field, size) => {
    const { kek, w } = await recovery();
    const over = b64u(new Uint8Array(size + 1));
    expect(await failure(unwrapDek({ ...w, [field]: over }, kek, ACCOUNT))).toBe("format");
    expect(decodeBase64url).not.toHaveBeenCalledWith(over);
  });

  test("padded or standard-alphabet base64 is a format failure", async () => {
    const { kek, w } = await recovery();
    expect(await failure(unwrapDek({ ...w, kc: `${w.kc}==` }, kek, ACCOUNT))).toBe("format");
    const std = w.ct.replace(/-/g, "+").replace(/_/g, "/");
    const bent = std === w.ct ? `+${w.ct.slice(1)}` : std;
    expect(await failure(unwrapDek({ ...w, ct: bent }, kek, ACCOUNT))).toBe("format");
  });
});

describe("ids and the prf salt from the server", () => {
  test.each([
    ["an id of 25 characters", { id: ID.slice(1) }],
    ["an id of 27 characters", { id: `${ID}0` }],
    ["a lower-case id", { id: ID.toLowerCase() }],
    ["a U in the kid", { kid: `U${KID.slice(1)}` }],
    ["a kid with a non-zero pad bit", { kid: `${KID.slice(0, 25)}X` }],
    ["a lone surrogate in the kid", { kid: `\uD800${KID.slice(1)}` }],
  ])("%s is a format failure", async (_, bend) => {
    const { kek, w } = await recovery();
    expect(await failure(unwrapDek({ ...w, ...bend }, kek, ACCOUNT))).toBe("format");
  });

  test("wrapDek takes only ids that newId makes", async () => {
    const dek = await newDek();
    const kek = await makeKek(seq(32));
    const p = {
      dek,
      kek,
      kind: "recovery",
      id: ID,
      accountId: ACCOUNT,
      kid: KID,
      kgen: 1,
    } as const;
    await expect(wrapDek({ ...p, id: "W" })).rejects.toThrow(RangeError);
    await expect(wrapDek({ ...p, kid: "K" })).rejects.toThrow(RangeError);
  });

  async function prfWrapper(): Promise<{ w: Wrapper; salt: Uint8Array }> {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const kek = await prfKek(crypto.getRandomValues(new Uint8Array(32)), salt);
    const p = { dek: await newDek(), kek, id: ID, accountId: ACCOUNT, kid: KID, kgen: 1 };
    const w = await wrapDek({ ...p, kind: "prf", credentialId: "Y3JlZC0x", salt });
    return { w, salt };
  }

  test("wrapperSalt gives the 32-byte salt of a prf wrapper", async () => {
    const { w, salt } = await prfWrapper();
    expect(wrapperSalt(w)).toEqual(salt);
  });

  test.each([
    ["a 31-byte salt", (w: Wrapper) => ({ ...w, salt: b64u(seq(31)) })],
    ["a 33-byte salt", (w: Wrapper) => ({ ...w, salt: b64u(seq(33)) })],
    ["a standard-alphabet salt", (w: Wrapper) => ({ ...w, salt: `+${w.salt!.slice(1)}` })],
    ["no salt", (w: Wrapper) => ({ ...w, salt: undefined })],
    ["a recovery wrapper", (w: Wrapper) => ({ ...w, kind: "recovery" as const })],
  ])("wrapperSalt: %s is a format failure", async (_, bend) => {
    const { w } = await prfWrapper();
    expect(await failure(() => wrapperSalt(bend(w)))).toBe("format");
  });
});
