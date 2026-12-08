import { describe, test, expect } from "vitest";
import {
  b64u,
  concat,
  crockford,
  ctEqual,
  fromHex,
  newId,
  randomBytes,
  toHex,
  u32be,
  u64be,
  unb64u,
  uncrockford,
  utf8,
} from "./bytes";
import { seq } from "./test-helpers";

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]+$/;

describe("integers", () => {
  test("u32be is four big-endian bytes", () => {
    expect([...u32be(1)]).toEqual([0, 0, 0, 1]);
    expect([...u32be(0xfffffffe)]).toEqual([0xff, 0xff, 0xff, 0xfe]);
  });

  test("u64be holds values past 32 bits", () => {
    expect([...u64be(2 ** 40 + 5)]).toEqual([0, 0, 1, 0, 0, 0, 0, 5]);
    expect(toHex(u64be(Number.MAX_SAFE_INTEGER))).toBe("001fffffffffffff");
  });

  test("out-of-range values throw instead of wrapping", () => {
    expect(() => u32be(2 ** 32)).toThrow(RangeError);
    expect(() => u32be(-1)).toThrow(RangeError);
    expect(() => u32be(1.5)).toThrow(RangeError);
    expect(() => u64be(2 ** 53)).toThrow(RangeError);
    expect(() => u64be(-1)).toThrow(RangeError);
  });
});

describe("ctEqual", () => {
  test("equal, unequal and different lengths", () => {
    expect(ctEqual(seq(16), seq(16))).toBe(true);
    expect(ctEqual(seq(16), seq(16, 1))).toBe(false);
    expect(ctEqual(seq(16), seq(15))).toBe(false);
    expect(ctEqual(seq(15), seq(16))).toBe(false);
    expect(ctEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });
});

describe("Crockford base32", () => {
  test("newId is 26 Crockford characters and never repeats", () => {
    const ids = new Set(Array.from({ length: 100 }, newId));
    expect(ids.size).toBe(100);
    for (const id of ids) {
      expect(id).toHaveLength(26);
      expect(id).toMatch(CROCKFORD);
    }
  });

  test("encodes most significant bit first, zero bits padding the end", () => {
    expect(crockford(seq(16))).toBe("000G40R40M30E209185GR38E1W");
    expect(crockford(new Uint8Array([0xff]))).toBe("ZW");
    expect(crockford(new Uint8Array(0))).toBe("");
  });

  test("round-trips random lengths", () => {
    for (let n = 0; n < 40; n++) {
      const b = randomBytes(n);
      expect(uncrockford(crockford(b))).toEqual(b);
    }
  });

  test("decoding refuses other characters, non-zero pad bits and a dangling character", () => {
    expect(uncrockford("ZW")).toEqual(new Uint8Array([0xff]));
    expect(uncrockford("ZX")).toBeNull(); // pad bit set
    expect(uncrockford("ZU")).toBeNull(); // U is not in the alphabet
    expect(uncrockford("zw")).toBeNull(); // callers normalise case first
    expect(uncrockford("0")).toBeNull(); // five bits make no byte
    expect(uncrockford("000")).toBeNull(); // one byte is two characters, not three
  });
});

describe("encodings", () => {
  test("base64url without padding round-trips", () => {
    const b = new Uint8Array([0xfb, 0xff, 0xfe]);
    expect(b64u(b)).toBe("-__-");
    expect(unb64u("-__-")).toEqual(b);
    expect(unb64u(b64u(seq(33)))).toEqual(seq(33));
  });

  test("hex round-trips and refuses odd or foreign input", () => {
    expect(toHex(seq(4, 0xfd))).toBe("fdfeff00");
    expect(fromHex("fdfeff00")).toEqual(seq(4, 0xfd));
    expect(() => fromHex("abc")).toThrow();
    expect(() => fromHex("zz")).toThrow();
  });

  test("utf8 and concat", () => {
    expect([...utf8("é")]).toEqual([0xc3, 0xa9]);
    expect(concat(seq(2), new Uint8Array(0), seq(1, 9))).toEqual(new Uint8Array([0, 1, 9]));
  });

  test("randomBytes gives the length asked for", () => {
    expect(randomBytes(12)).toHaveLength(12);
  });
});
