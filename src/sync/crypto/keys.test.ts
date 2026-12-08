import { describe, test, expect, vi, afterEach } from "vitest";
import { fromHex, toHex, utf8 } from "./bytes";
import {
  asNonExtractable,
  deriveKit,
  deriveKitBytes,
  ed25519FromSeed,
  hkdf,
  kitMessage,
  makeKek,
  newDek,
  prfInput,
  prfKek,
  recoverySalt,
} from "./keys";
import { unwrapDek, wrapDek } from "./wrapper";
import { failure, sameKey, seq } from "./test-helpers";

afterEach(() => vi.restoreAllMocks());

const sha256 = async (s: string) =>
  toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(s))));

const SEED = seq(32); // 00 01 … 1f
const KIT = seq(16); // 00 01 … 0f
const SEED_PUBLIC = "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8";

describe("pinned constants", () => {
  test("prfInput() is SHA-256(prune/v1/prf)", async () => {
    expect(toHex(prfInput())).toBe(
      "d7d1749bbd3363dcadef5502ad02fac4188e0018d3519cafe37b60994fb620f2",
    );
    expect(toHex(prfInput())).toBe(await sha256("prune/v1/prf"));
  });

  test("recoverySalt() is SHA-256(prune/v1/recovery)", async () => {
    expect(toHex(recoverySalt())).toBe(
      "d5dba09c284236dd07375912f081f370dd01e97074acb8043869f1f31fd8eefb",
    );
    expect(toHex(recoverySalt())).toBe(await sha256("prune/v1/recovery"));
  });

  test("each call is a fresh copy: changing one changes nothing else", async () => {
    const lookup = toHex((await deriveKitBytes(KIT)).lookupId);
    prfInput().fill(0);
    recoverySalt().fill(0);
    expect(toHex(prfInput())).toBe(await sha256("prune/v1/prf"));
    expect(toHex(recoverySalt())).toBe(await sha256("prune/v1/recovery"));
    expect(toHex((await deriveKitBytes(KIT)).lookupId)).toBe(lookup);
  });
});

describe("Ed25519 from a seed (vectors computed with Go's crypto/ed25519)", () => {
  test("public key and the create signature", async () => {
    const k = await ed25519FromSeed(SEED);
    expect(toHex(k.publicKey)).toBe(SEED_PUBLIC);
    const msg = kitMessage("create", "http://localhost:4321", seq(32, 0xa0));
    expect(toHex(await k.sign(msg))).toBe(
      "d196c843dda4a5584e254f104ef834530929f56c3476a00f77857ef7a2d3f72f" +
        "5d6621aad2a2f597ecac664819711b43b5033ba39e5b7fe76da4ce03f505b103",
    );
  });

  test("the shared signin vector (index 4.5): message, public key, signature", async () => {
    const msg = kitMessage("signin", "https://prune.day", seq(32, 0x40));
    expect(toHex(msg)).toBe(
      "676f2d617574682f6b657970726f6f662f7631007369676e696e00" +
        "68747470733a2f2f7072756e652e64617900" +
        "404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f",
    );
    const k = await ed25519FromSeed(SEED);
    expect(toHex(k.publicKey)).toBe(SEED_PUBLIC);
    expect(toHex(await k.sign(msg))).toBe(
      "2a40edeb3b4ae70412bc16651b641cc841e7a80310ae58de0996df6699e9b90d" +
        "23810a6cdc8089f24834ca3ff0fffecce00e34eb5b3931d2dd461ef5a6424b03",
    );
  });

  test("signs with a non-extractable key; the PKCS#8 bytes are zeroed", async () => {
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    const sign = vi.spyOn(crypto.subtle, "sign");
    const k = await ed25519FromSeed(SEED);
    await k.sign(utf8("m"));
    const pkcs8 = importKey.mock.calls.filter(([format]) => format === "pkcs8");
    expect(pkcs8.map(([, , , extractable]) => extractable)).toEqual([true, false]);
    for (const [, data] of pkcs8)
      expect(new Uint8Array(data as Uint8Array).every((b) => b === 0)).toBe(true);
    expect((sign.mock.calls[0][1] as CryptoKey).extractable).toBe(false);
  });

  test("a seed of the wrong size throws", async () => {
    await expect(ed25519FromSeed(seq(31))).rejects.toThrow(RangeError);
  });

  test("a server challenge of the wrong size is a format failure", async () => {
    for (const challenge of [seq(31), seq(33), new Uint8Array(0)]) {
      expect(await failure(() => kitMessage("signin", "https://prune.day", challenge))).toBe(
        "format",
      );
    }
    const kit = await deriveKit(KIT);
    expect(await failure(kit.sign("signin", "https://prune.day", seq(31)))).toBe("format");
  });
});

describe("kit derivation (vectors computed with Go's crypto/hkdf)", () => {
  test("lookupId, signSeed and KEK_rk", async () => {
    const b = await deriveKitBytes(KIT);
    expect(toHex(b.lookupId)).toBe("781c445eba81a950af0cdb6f8ddfa835");
    expect(toHex(b.signSeed)).toBe(
      "a3d1573b8967af285d5f3b852bb4287b442db09e0bb69ee837351fdc1e04183e",
    );
    expect(toHex(b.kekRaw)).toBe(
      "4c2b5f430a3ecb0344b6c5c5d880a078da958a740227115c59e4cfbfb0a93662",
    );
  });

  test("deriveKit: lookupId, the kit public key, a verifiable signature and the KEK", async () => {
    const kit = await deriveKit(KIT);
    expect(toHex(kit.lookupId)).toBe("781c445eba81a950af0cdb6f8ddfa835");
    expect(toHex(kit.publicKey)).toBe(
      "0b0f12c259b43275493d6a535dd348fa06e1f6227f36d35241a235587d2565d4",
    );

    const challenge = seq(32, 0x40);
    const sig = await kit.sign("signin", "https://prune.day", challenge);
    const pub = await crypto.subtle.importKey("raw", kit.publicKey, "Ed25519", false, ["verify"]);
    const msg = kitMessage("signin", "https://prune.day", challenge);
    expect(await crypto.subtle.verify("Ed25519", pub, sig, msg)).toBe(true);
    const other = kitMessage("stepup", "https://prune.day", challenge);
    expect(await crypto.subtle.verify("Ed25519", pub, sig, other)).toBe(false);

    // kit.kek is the KEK built from KEK_rk: a wrapper made with one opens with the other.
    const dek = await newDek();
    const ids = { id: "000G40R40M30E209185GR38E1W", kid: "Y1VMKYAGF4BYJE1J8N8V8HNX9W" };
    const p = { dek, kind: "recovery", accountId: "A", kgen: 1, ...ids } as const;
    const w = await wrapDek({ ...p, kek: kit.kek });
    const fromRaw = await makeKek((await deriveKitBytes(KIT)).kekRaw);
    expect(await sameKey(dek, await unwrapDek(w, fromRaw, "A"))).toBe(true);
  });

  test("a kit secret of the wrong size throws", async () => {
    await expect(deriveKitBytes(seq(15))).rejects.toThrow(RangeError);
  });
});

describe("KEKs and DEKs", () => {
  test("commit key: HKDF(KEK, empty salt, prune/v1/commit), cross-checked with Go", async () => {
    const kekRk = fromHex("4c2b5f430a3ecb0344b6c5c5d880a078da958a740227115c59e4cfbfb0a93662");
    expect(toHex(await hkdf(kekRk, new Uint8Array(0), "prune/v1/commit", 32))).toBe(
      "026120046232d3a8a3a4b404f0cb26db623b50eec295d02b6098749a09fad765",
    );
  });

  test("KEK halves are non-extractable", async () => {
    const kek = await makeKek(seq(32));
    expect(kek.aes.extractable).toBe(false);
    expect(kek.commit.extractable).toBe(false);
  });

  test("weaker inputs throw: a short KEK or PRF output, and a server salt of the wrong size", async () => {
    await expect(makeKek(seq(16))).rejects.toThrow(RangeError);
    await expect(prfKek(seq(16), seq(32))).rejects.toThrow(RangeError);
    expect(await failure(prfKek(seq(32), seq(31)))).toBe("format");
    expect(await failure(prfKek(seq(32), seq(33)))).toBe("format");
  });

  test("newDek is an extractable AES-256-GCM key; asNonExtractable keeps its bytes", async () => {
    const dek = await newDek();
    expect(dek.extractable).toBe(true);
    expect(dek.algorithm).toEqual({ name: "AES-GCM", length: 256 });
    const locked = await asNonExtractable(dek);
    expect(locked.extractable).toBe(false);
    expect(await sameKey(dek, locked)).toBe(true);
  });
});
