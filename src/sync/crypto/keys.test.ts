import { describe, test, expect, vi, afterEach } from "vitest";
import { CryptoFailure, fromHex, isId, randomBytes, toHex, uncrockford, utf8 } from "./bytes";
import { deriveBoardKeys, ed25519FromSeed, signSeedOf } from "./keys";
import { seq } from "./test-helpers";
import vectors from "./vectors.json";

afterEach(() => vi.restoreAllMocks());

const V = vectors.derivation;
const SECRET = fromHex(V.secretHex);

const sha256 = async (s: string) =>
  toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(s))));

describe("deriveBoardKeys (vectors computed with Go's crypto/hkdf and crypto/ed25519)", () => {
  test("boardId and public key match the vector", async () => {
    const k = await deriveBoardKeys(SECRET);
    expect(k.boardId).toBe(V.boardId);
    expect(toHex(k.publicKey)).toBe(V.publicKeyHex);
    expect(k.boardId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(isId(k.boardId)).toBe(true);
    expect(uncrockford(k.boardId)).toHaveLength(16);
  });

  test("the HKDF salt is SHA-256(prune/v1/recovery)", async () => {
    const importKey = vi.spyOn(crypto.subtle, "deriveBits");
    await deriveBoardKeys(SECRET);
    const salts = importKey.mock.calls.map(([p]) =>
      toHex(new Uint8Array((p as HkdfParams).salt as Uint8Array)),
    );
    expect(new Set(salts)).toEqual(new Set([await sha256("prune/v1/recovery")]));
  });

  test("dek is non-extractable AES-256-GCM and is the prune/v1/dek key of the vector", async () => {
    const k = await deriveBoardKeys(SECRET);
    expect(k.dek.extractable).toBe(false);
    expect(k.dek.algorithm).toEqual({ name: "AES-GCM", length: 256 });
    await expect(crypto.subtle.exportKey("raw", k.dek)).rejects.toThrow();
    const raw = await crypto.subtle.importKey("raw", fromHex(V.dekHex), "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
    const iv = new Uint8Array(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, raw, utf8("probe"));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, k.dek, ct);
    expect(new TextDecoder().decode(pt)).toBe("probe");
  });

  test("signKey is a non-extractable Ed25519 signing key", async () => {
    const k = await deriveBoardKeys(SECRET);
    expect(k.signKey.extractable).toBe(false);
    expect(k.signKey.algorithm).toEqual({ name: "Ed25519" });
    expect(k.signKey.usages).toEqual(["sign"]);
  });

  test("the same secret gives the same board, another secret another", async () => {
    const a = await deriveBoardKeys(SECRET);
    expect((await deriveBoardKeys(SECRET)).boardId).toBe(a.boardId);
    expect((await deriveBoardKeys(seq(16, 1))).boardId).not.toBe(a.boardId);
  });

  test("every raw derived buffer is zeroed once the keys exist", async () => {
    const real = crypto.subtle.deriveBits.bind(crypto.subtle);
    const raw: Uint8Array[] = [];
    vi.spyOn(crypto.subtle, "deriveBits").mockImplementation(async (...args) => {
      const bits = await real(...args);
      raw.push(new Uint8Array(bits)); // shares memory with the buffer the code wraps
      return bits;
    });
    await deriveBoardKeys(SECRET);
    expect(raw).toHaveLength(3); // lookup, sign seed, dek
    // lookup is the public board id; the seed and the dek are secrets
    for (const secret of raw.slice(1)) expect(secret.every((b) => b === 0)).toBe(true);
  });

  test("a kit secret of the wrong size throws", async () => {
    await expect(deriveBoardKeys(seq(15))).rejects.toThrow(RangeError);
  });
});

describe("Ed25519 from a seed", () => {
  test("signSeed of the vector gives the vector public key", async () => {
    const k = await ed25519FromSeed(fromHex(V.signSeedHex));
    expect(toHex(k.publicKey)).toBe(V.publicKeyHex);
  });

  test("two imports, the first extractable, the second not; the PKCS#8 bytes are zeroed", async () => {
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    await ed25519FromSeed(seq(32));
    const pkcs8 = importKey.mock.calls.filter(([format]) => format === "pkcs8");
    expect(pkcs8.map(([, , , extractable]) => extractable)).toEqual([true, false]);
    for (const [, data] of pkcs8) {
      expect(new Uint8Array(data as Uint8Array).every((b) => b === 0)).toBe(true);
    }
  });

  test("a seed of the wrong size throws", async () => {
    await expect(ed25519FromSeed(seq(31))).rejects.toThrow(RangeError);
  });
});

describe("a typed kit whose seed starts with a zero byte", () => {
  async function zeroSeedSecret(): Promise<Uint8Array<ArrayBuffer>> {
    for (let i = 0; i < 100_000; i++) {
      const s = randomBytes(16);
      if ((await signSeedOf(s))[0] === 0) return s;
    }
    throw new Error("no zero-seed secret found");
  }

  test("is refused as a format failure before any Ed25519 import, on every engine", async () => {
    const secret = await zeroSeedSecret();
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    const err = await deriveBoardKeys(secret).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CryptoFailure);
    expect((err as CryptoFailure).reason).toBe("format");
    expect(importKey.mock.calls.filter(([, , alg]) => alg === "Ed25519")).toHaveLength(0);
  });

  test("a DataError from the Ed25519 import surfaces as the same failure", async () => {
    const real = crypto.subtle.importKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "importKey").mockImplementation(((...args: unknown[]) =>
      args[0] === "pkcs8"
        ? Promise.reject(new DOMException("bad key", "DataError"))
        : (real as (...a: unknown[]) => Promise<CryptoKey>)(
            ...args,
          )) as typeof crypto.subtle.importKey);
    const err = await deriveBoardKeys(SECRET).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CryptoFailure);
    expect((err as CryptoFailure).reason).toBe("format");
  });

  test("the raw-seed helper still takes the vector seed 00..1f (it is not a kit)", async () => {
    expect((await ed25519FromSeed(seq(32))).publicKey).toHaveLength(32);
  });
});
