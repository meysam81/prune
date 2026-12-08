import { describe, test, expect, vi, afterEach } from "vitest";
import { decodeBase64url } from "../../lib/webauthn";
import { toDoc, type BoardDoc } from "../../board/lib/model";
import { boardOf, makeTask } from "../../board/lib/test-fixtures";
import { b64u, randomBytes, unb64u, utf8 } from "./bytes";
import { newDek } from "./keys";
import {
  MAX_PADDED,
  TooLargeError,
  boardAad,
  openBoard,
  padPlain,
  sealBoard,
  unpadPlain,
  type Envelope,
} from "./envelope";
import { CryptoFailure } from "./wrapper";
import { failure, flipped, seeded, seq } from "./test-helpers";

// The real decoder, wrapped so a test can prove a field was never decoded.
vi.mock("../../lib/webauthn", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/webauthn")>();
  return { ...real, decodeBase64url: vi.fn(real.decodeBase64url) };
});

afterEach(() => vi.clearAllMocks());

const MiB = 1024 * 1024;
const ACCOUNT = "0J8K4Z7XQ2M3R";
const KID = "Y1VMKYAGF4BYJE1J8N8V8HNX9W";

const docWith = (body: string, title = "Buy milk"): BoardDoc =>
  toDoc(boardOf([makeTask({ title, body })]));

async function sealed(doc = docWith("")) {
  const dek = await newDek();
  const env = await sealBoard({ doc, dek, accountId: ACCOUNT, ver: 7, kid: KID, kgen: 2 });
  return { doc, dek, env };
}

/** Encrypts any plaintext under the board AAD, as a buggy or newer client could. */
async function envelopeOf(dek: CryptoKey, plain: Uint8Array<ArrayBuffer>): Promise<Envelope> {
  const n = randomBytes(12);
  const additionalData = boardAad(ACCOUNT, 1, KID, 1);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: n, additionalData }, dek, plain);
  return { v: 1, kid: KID, kgen: 1, ver: 1, n: b64u(n), ct: b64u(new Uint8Array(ct)) };
}

describe("seal and open", () => {
  test("round trip: shape, a 12-byte nonce, the 4 KiB minimum, and the same document", async () => {
    const { doc, dek, env } = await sealed();
    expect(env).toEqual({ v: 1, kid: KID, kgen: 2, ver: 7, n: env.n, ct: env.ct });
    expect(unb64u(env.n)).toHaveLength(12);
    expect(unb64u(env.ct)).toHaveLength(4096 + 16);
    expect(await openBoard(env, dek, ACCOUNT)).toEqual(doc);
  });

  test("sealBoard takes only a kid that newId makes", async () => {
    const doc = docWith("");
    const dek = await newDek();
    const p = { doc, dek, accountId: ACCOUNT, ver: 1, kid: "K", kgen: 1 };
    await expect(sealBoard(p)).rejects.toThrow(RangeError);
  });

  test("two seals of one document use different nonces", async () => {
    const { doc, dek, env } = await sealed();
    const again = await sealBoard({ doc, dek, accountId: ACCOUNT, ver: 7, kid: KID, kgen: 2 });
    expect(again.n).not.toBe(env.n);
  });

  test.each([
    ["accountId", (e: Envelope) => ({ e, account: "0J8K4Z7XQ2M3S" })],
    ["ver", (e: Envelope) => ({ e: { ...e, ver: 8 }, account: ACCOUNT })],
    [
      "kid",
      (e: Envelope) => ({ e: { ...e, kid: "Y1VMKYAGF4BYJE1J8N8V8HNX90" }, account: ACCOUNT }),
    ],
    ["kgen", (e: Envelope) => ({ e: { ...e, kgen: 3 }, account: ACCOUNT })],
  ])("another %s fails decryption", async (_, swap) => {
    const { dek, env } = await sealed();
    const s = swap(env);
    expect(await failure(openBoard(s.e, dek, s.account))).toBe("decrypt");
  });

  test("a flipped ciphertext byte or another DEK fails decryption", async () => {
    const { dek, env } = await sealed();
    const bent = { ...env, ct: b64u(flipped(unb64u(env.ct), 100)) };
    expect(await failure(openBoard(bent, dek, ACCOUNT))).toBe("decrypt");
    expect(await failure(openBoard(env, await newDek(), ACCOUNT))).toBe("decrypt");
  });

  test.each([
    ["v 2", (e: Envelope) => ({ ...e, v: 2 })],
    ["ver 0", (e: Envelope) => ({ ...e, ver: 0 })],
    ["ver 2^53", (e: Envelope) => ({ ...e, ver: 2 ** 53 })],
    ["kgen 0", (e: Envelope) => ({ ...e, kgen: 0 })],
    ["an 11-byte nonce", (e: Envelope) => ({ ...e, n: b64u(seq(11)) })],
    ["a ct shorter than a tag", (e: Envelope) => ({ ...e, ct: b64u(seq(15)) })],
    ["a ct over 2 MiB + 16", (e: Envelope) => ({ ...e, ct: b64u(new Uint8Array(2 * MiB + 17)) })],
    ["not base64", (e: Envelope) => ({ ...e, ct: "!!!!" })],
    ["a kid that is not an id", (e: Envelope) => ({ ...e, kid: "K" })],
    ["a lone surrogate in the kid", (e: Envelope) => ({ ...e, kid: `\uD800${KID.slice(1)}` })],
  ])("%s is a format failure", async (_, bend) => {
    const { dek, env } = await sealed();
    expect(await failure(openBoard(bend(env) as Envelope, dek, ACCOUNT))).toBe("format");
  });

  test.each([
    ["n", 12],
    ["ct", 2 * MiB + 16],
  ] as const)(
    "a %s one byte over its cap fails as format before it is decoded",
    async (field, max) => {
      const { dek, env } = await sealed();
      const over = b64u(new Uint8Array(max + 1));
      expect(await failure(openBoard({ ...env, [field]: over }, dek, ACCOUNT))).toBe("format");
      expect(decodeBase64url).not.toHaveBeenCalledWith(over);
    },
  );

  test("valid ciphertext with bad padding, bad UTF-8 or bad JSON is a format failure", async () => {
    const dek = await newDek();
    const noMarker = await envelopeOf(dek, new Uint8Array(4096));
    const badUtf8 = await envelopeOf(dek, padPlain(new Uint8Array([0xff, 0xfe])));
    const badJson = await envelopeOf(dek, padPlain(utf8("{not json")));
    expect(await failure(openBoard(noMarker, dek, ACCOUNT))).toBe("format");
    expect(await failure(openBoard(badUtf8, dek, ACCOUNT))).toBe("format");
    expect(await failure(openBoard(badJson, dek, ACCOUNT))).toBe("format");
  });

  test("the AAD layout of index 4.3 (envelopes on the server must stay readable)", () => {
    expect(boardAad("A", 2 ** 40 + 5, "K", 2)).toEqual(
      // prettier-ignore
      new Uint8Array([
        ...utf8("prune/v1/board\0A\0"),
        0, 0, 1, 0, 0, 0, 0, 5, 0, // uint64be(2^40 + 5), then the separator
        ...utf8("K\0"),
        0, 0, 0, 2, // uint32be(2)
      ]),
    );
  });
});

describe("padding (ISO/IEC 7816-4, powers of two from 4 KiB to 2 MiB)", () => {
  test.each([
    [0, 4096],
    [1, 4096],
    [4095, 4096],
    [4096, 8192], // the 0x80 byte forces the next size
    [8191, 8192],
    [MiB, 2 * MiB],
    [2 * MiB - 1, 2 * MiB],
  ])("%i bytes pad to %i", (len, size) => {
    const out = padPlain(new Uint8Array(len).fill(0x41));
    expect(out).toHaveLength(size);
    expect(out[len]).toBe(0x80);
    expect(out.subarray(len + 1).every((b) => b === 0)).toBe(true);
  });

  test("2 MiB of plaintext does not fit (the marker needs a byte)", () => {
    expect(() => padPlain(new Uint8Array(2 * MiB))).toThrow(TooLargeError);
  });

  test("unpad inverts pad for 100 random sizes, trailing zero and 0x80 bytes included", () => {
    const bytes = seeded(3);
    for (let k = 0; k < 100; k++) {
      const [a, b, c, d] = bytes(4);
      const size = ((a << 16) | (b << 8) | c) % (1 << (12 + (k % 10)));
      const plain = new Uint8Array(size);
      for (let i = 0; i < size; i++) plain[i] = (i * 31 + d) & 0xff;
      if (size > 2) plain.set([0x80, 0], size - 2);
      expect(unpadPlain(padPlain(plain))).toEqual(plain);
    }
  });

  test("unpad refuses a block with no marker or a wrong last non-zero byte", () => {
    expect(() => unpadPlain(new Uint8Array(4096))).toThrow(CryptoFailure);
    const wrong = new Uint8Array(4096);
    wrong[10] = 0x81;
    expect(() => unpadPlain(wrong)).toThrow(CryptoFailure);
  });
});

describe("the 2 MiB cap counts bytes, not characters (Review Focus 3)", () => {
  test("emoji notes under the cap in string length but over it in UTF-8 do not seal", async () => {
    const doc = docWith("😀".repeat(600_000));
    expect(JSON.stringify(doc).length).toBeLessThan(MAX_PADDED - 1);
    expect(utf8(JSON.stringify(doc)).length).toBeGreaterThan(MAX_PADDED - 1);
    const dek = await newDek();
    await expect(
      sealBoard({ doc, dek, accountId: ACCOUNT, ver: 1, kid: KID, kgen: 1 }),
    ).rejects.toThrow(TooLargeError);
  });

  test("a document of exactly 2 MiB - 1 bytes seals to 2 MiB + 16 and opens", async () => {
    const base = utf8(JSON.stringify(docWith(""))).length;
    const doc = docWith("a".repeat(MAX_PADDED - 1 - base));
    expect(utf8(JSON.stringify(doc)).length).toBe(2 * MiB - 1);
    const { dek, env } = await sealed(doc);
    expect(unb64u(env.ct)).toHaveLength(2 * MiB + 16);
    expect(await openBoard(env, dek, ACCOUNT)).toEqual(doc);
  });
});
