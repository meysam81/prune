import { describe, test, expect, vi, afterEach } from "vitest";
import { toDoc, type BoardDoc } from "../../board/lib/model";
import { boardOf, makeTask } from "../../board/lib/test-fixtures";
import { CryptoFailure, b64u, randomBytes, unb64u, utf8 } from "./bytes";
import { deriveBoardKeys } from "./keys";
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
import { failure, flipped, seeded, seq } from "./test-helpers";

afterEach(() => vi.restoreAllMocks());

const KiB = 1024;
const MAX_PLAIN = MAX_PADDED - 1; // 524,287 bytes: the 0x80 marker needs the last one

const docWith = (body: string, title = "Buy milk"): BoardDoc =>
  toDoc(boardOf([makeTask({ title, body })]));

const keysPromise = deriveBoardKeys(seq(16));
const otherKeys = deriveBoardKeys(seq(16, 1));

async function sealed(doc = docWith("")) {
  const { dek, boardId } = await keysPromise;
  const env = await sealBoard({ doc, dek, boardId, ver: 7 });
  return { doc, dek, boardId, env };
}

/** Encrypts any plaintext under the board AAD, as a buggy or newer client could. */
async function envelopeOf(plain: Uint8Array<ArrayBuffer>): Promise<Envelope> {
  const { dek, boardId } = await keysPromise;
  const n = randomBytes(12);
  const additionalData = boardAad(boardId, 1);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: n, additionalData }, dek, plain);
  return { v: 1, ver: 1, n: b64u(n), ct: b64u(new Uint8Array(ct)) };
}

describe("seal and open", () => {
  test("round trip: exactly v, ver, n, ct; a 12-byte nonce; the 4 KiB minimum", async () => {
    const { doc, dek, boardId, env } = await sealed();
    expect(Object.keys(env).sort()).toEqual(["ct", "n", "v", "ver"]);
    expect(env.v).toBe(1);
    expect(env.ver).toBe(7);
    expect(unb64u(env.n)).toHaveLength(12);
    expect(unb64u(env.ct)).toHaveLength(4096 + 16);
    expect(await openBoard(env, dek, boardId)).toEqual(doc);
  });

  test("another board id, or another ver, fails decryption", async () => {
    const { dek, boardId, env } = await sealed();
    const other = (await otherKeys).boardId;
    expect(other).not.toBe(boardId);
    expect(await failure(openBoard(env, dek, other))).toBe("decrypt");
    expect(await failure(openBoard({ ...env, ver: 8 }, dek, boardId))).toBe("decrypt");
  });

  test("a flipped ciphertext byte or another key fails decryption", async () => {
    const { dek, boardId, env } = await sealed();
    const bent = { ...env, ct: b64u(flipped(unb64u(env.ct), 100)) };
    expect(await failure(openBoard(bent, dek, boardId))).toBe("decrypt");
    expect(await failure(openBoard(env, (await otherKeys).dek, boardId))).toBe("decrypt");
  });

  test("100 seals of one document use 100 distinct nonces", async () => {
    const { doc, dek, boardId } = await sealed();
    const nonces = new Set<string>();
    for (let i = 0; i < 100; i++) nonces.add((await sealBoard({ doc, dek, boardId, ver: 1 })).n);
    expect(nonces.size).toBe(100);
  });

  test("ver outside 1..2^53-1 does not seal; 2^53-1 seals and opens", async () => {
    const { doc, dek, boardId } = await sealed();
    for (const ver of [0, 1.5, NaN, 2 ** 53]) {
      await expect(sealBoard({ doc, dek, boardId, ver })).rejects.toThrow(RangeError);
    }
    const env = await sealBoard({ doc, dek, boardId, ver: Number.MAX_SAFE_INTEGER });
    expect(await openBoard(env, dek, boardId)).toEqual(doc);
  });

  test("sealBoard takes only a board id", async () => {
    const { doc, dek } = await sealed();
    await expect(sealBoard({ doc, dek, boardId: "K", ver: 1 })).rejects.toThrow(RangeError);
  });

  test.each([
    ["v 2", (e: Envelope) => ({ ...e, v: 2 })],
    ["no v", (e: Envelope) => ({ ...e, v: undefined })],
    ["a missing n", (e: Envelope) => ({ ...e, n: undefined })],
    ["a missing ct", (e: Envelope) => ({ ...e, ct: undefined })],
    ["a string ver", (e: Envelope) => ({ ...e, ver: "7" })],
    ["ver 0", (e: Envelope) => ({ ...e, ver: 0 })],
    ["ver 2^53", (e: Envelope) => ({ ...e, ver: 2 ** 53 })],
    ["an 11-byte nonce", (e: Envelope) => ({ ...e, n: b64u(seq(11)) })],
    ["a ct shorter than a tag", (e: Envelope) => ({ ...e, ct: b64u(seq(15)) })],
    [
      "a ct over 512 KiB + 16",
      (e: Envelope) => ({ ...e, ct: b64u(new Uint8Array(512 * KiB + 17)) }),
    ],
    ["not base64", (e: Envelope) => ({ ...e, ct: "!!!!" })],
    ["not an object", () => "text"],
    ["null", () => null],
  ])("%s is a format failure", async (_, bend) => {
    const { dek, boardId, env } = await sealed();
    expect(await failure(openBoard(bend(env), dek, boardId))).toBe("format");
  });

  test("unknown extra fields are ignored", async () => {
    const { doc, dek, boardId, env } = await sealed();
    expect(await openBoard({ ...env, extra: 1, other: "x" }, dek, boardId)).toEqual(doc);
  });

  test("a field one byte over its cap fails as format before it is decoded", async () => {
    const { dek, boardId, env } = await sealed();
    vi.spyOn(globalThis, "atob");
    for (const [field, max] of [
      ["n", 12],
      ["ct", MAX_PADDED + 16],
    ] as const) {
      const over = b64u(new Uint8Array(max + 1));
      expect(await failure(openBoard({ ...env, [field]: over }, dek, boardId))).toBe("format");
    }
    // The valid sibling field may be decoded first; the oversized one never is.
    for (const [arg] of vi.mocked(atob).mock.calls) expect(arg.length).toBeLessThan(40);
  });

  test("authenticated plaintext with bad padding, bad UTF-8 or bad JSON is a format failure", async () => {
    const { dek, boardId } = await sealed();
    const noMarker = await envelopeOf(new Uint8Array(4096));
    const badUtf8 = await envelopeOf(padPlain(new Uint8Array([0xff, 0xfe])));
    const badJson = await envelopeOf(padPlain(utf8("{not json")));
    expect(await failure(openBoard(noMarker, dek, boardId))).toBe("format");
    expect(await failure(openBoard(badUtf8, dek, boardId))).toBe("format");
    expect(await failure(openBoard(badJson, dek, boardId))).toBe("format");
  });

  test("authenticated, validly padded JSON whose size is not a power of two in range is a format failure", async () => {
    const { dek, boardId } = await sealed();
    const json = utf8("{}");
    for (const size of [4095, 5000, 2048, 2 * MAX_PADDED]) {
      const plain = new Uint8Array(size);
      plain.set(json);
      plain[json.length] = 0x80;
      expect(await failure(openBoard(await envelopeOf(plain), dek, boardId))).toBe("format");
    }
    // The same JSON at a legal size opens, so only the size was wrong above.
    const ok = new Uint8Array(4096);
    ok.set(json);
    ok[json.length] = 0x80;
    expect(await openBoard(await envelopeOf(ok), dek, boardId)).toEqual({});
  });

  test("authenticated bytes that are not valid UTF-8 are a format failure, never repaired", async () => {
    const { dek, boardId } = await sealed();
    // `"` 0xff `"` would parse as a string if invalid bytes were replaced with U+FFFD.
    const plain = padPlain(new Uint8Array([0x22, 0xff, 0x22]));
    expect(await failure(openBoard(await envelopeOf(plain), dek, boardId))).toBe("format");
  });

  test("the AAD layout (envelopes on the server must stay readable)", () => {
    expect(boardAad("A", 2 ** 40 + 5)).toEqual(
      new Uint8Array([...utf8("prune/v1/board\0A\0"), 0, 0, 1, 0, 0, 0, 0, 5]),
    );
  });
});

describe("padding (ISO/IEC 7816-4, powers of two from 4 KiB to 512 KiB)", () => {
  test.each([
    [0, 4096],
    [1, 4096],
    [4095, 4096],
    [4096, 8192], // the 0x80 byte forces the next size
    [8191, 8192],
    [MAX_PADDED / 2, MAX_PADDED],
    [MAX_PLAIN, MAX_PADDED],
  ])("%i bytes pad to %i", (len, size) => {
    const out = padPlain(new Uint8Array(len).fill(0x41));
    expect(out).toHaveLength(size);
    expect(out[len]).toBe(0x80);
    expect(out.subarray(len + 1).every((b) => b === 0)).toBe(true);
  });

  test("512 KiB of plaintext does not fit (the marker needs a byte)", () => {
    expect(() => padPlain(new Uint8Array(MAX_PADDED))).toThrow(TooLargeError);
  });

  test("unpad inverts pad for 100 random sizes, trailing zero and 0x80 bytes included", () => {
    const bytes = seeded(3);
    for (let k = 0; k < 100; k++) {
      const [a, b, c, d] = bytes(4);
      const size = ((a << 16) | (b << 8) | c) % (1 << (12 + (k % 7)));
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

describe("the 512 KiB cap counts bytes, not characters", () => {
  test("emoji under the cap in string length but over it in UTF-8 do not seal", async () => {
    const doc = docWith("😀".repeat(150_000));
    expect(JSON.stringify(doc).length).toBeLessThan(MAX_PLAIN);
    expect(utf8(JSON.stringify(doc)).length).toBeGreaterThan(MAX_PLAIN);
    const { dek, boardId } = await sealed();
    await expect(sealBoard({ doc, dek, boardId, ver: 1 })).rejects.toThrow(TooLargeError);
  });

  test("524,287 plaintext bytes seal to 512 KiB + 16 and open; 524,288 do not seal", async () => {
    const base = utf8(JSON.stringify(docWith(""))).length;
    const edge = docWith("a".repeat(MAX_PLAIN - base));
    expect(utf8(JSON.stringify(edge)).length).toBe(524_287);
    const { dek, boardId, env } = await sealed(edge);
    expect(unb64u(env.ct)).toHaveLength(MAX_PADDED + 16);
    expect(await openBoard(env, dek, boardId)).toEqual(edge);

    const over = docWith("a".repeat(MAX_PLAIN - base + 1));
    expect(utf8(JSON.stringify(over)).length).toBe(524_288);
    await expect(sealBoard({ doc: over, dek, boardId, ver: 1 })).rejects.toThrow(TooLargeError);
  });
});
