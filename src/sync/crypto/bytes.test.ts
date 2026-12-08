import { describe, test, expect, vi, afterEach } from "vitest";
import { decodeBase64url } from "../../lib/webauthn";
import {
  b64u,
  concat,
  crockford,
  ctEqual,
  fromHex,
  isId,
  newId,
  nulJoined,
  randomBytes,
  toHex,
  u32be,
  u64be,
  unb64u,
  unb64uMax,
  uncrockford,
  utf8,
} from "./bytes";
import { failure, seq } from "./test-helpers";

// The real decoder, wrapped so a test can prove a field was never decoded.
vi.mock("../../lib/webauthn", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/webauthn")>();
  return { ...real, decodeBase64url: vi.fn(real.decodeBase64url) };
});

afterEach(() => vi.clearAllMocks());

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

describe("AAD fields", () => {
  test("nulJoined joins UTF-8 strings and bytes with 0x00", () => {
    expect(nulJoined("ab", new Uint8Array([1, 0]), "é")).toEqual(
      new Uint8Array([0x61, 0x62, 0, 1, 0, 0, 0xc3, 0xa9]),
    );
  });

  test("a NUL or a lone surrogate in a string field throws: the encoding stays one-to-one", () => {
    expect(() => nulJoined("a\0b")).toThrow(RangeError);
    expect(() => nulJoined("\uD800")).toThrow(RangeError);
    expect(() => nulJoined("x\uDBFF")).toThrow(RangeError);
  });

  test("isId is true exactly for what newId makes", () => {
    for (let i = 0; i < 20; i++) expect(isId(newId())).toBe(true);
    const id = newId();
    expect(isId(id.slice(1))).toBe(false);
    expect(isId(`${id}0`)).toBe(false);
    expect(isId("000G40R40M30E209185GR38E1W".toLowerCase())).toBe(false);
    expect(isId("000G40R40M30E209185GR38E1X")).toBe(false); // pad bit set
    expect(isId(`U${id.slice(1)}`)).toBe(false);
    expect(isId(42 as unknown as string)).toBe(false);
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

describe("unb64uMax (server-supplied base64url)", () => {
  test("decodes up to the cap", () => {
    expect(unb64uMax(b64u(seq(16)), 16)).toEqual(seq(16));
    expect(unb64uMax(b64u(seq(3)), 16)).toEqual(seq(3));
    expect(unb64uMax("", 16)).toEqual(new Uint8Array(0));
  });

  test("one byte over the cap is a format failure, refused before decoding", async () => {
    for (const max of [12, 16, 48, 256]) {
      const over = b64u(new Uint8Array(max + 1));
      expect(await failure(() => unb64uMax(over, max))).toBe("format");
      expect(decodeBase64url).not.toHaveBeenCalledWith(over);
    }
  });

  test.each([
    ["standard-alphabet +", "AAA+"],
    ["standard-alphabet /", "AAA/"],
    ["padding", "AAA="],
    ["whitespace", "AA AA"],
    ["a newline", "AAAA\n"],
    ["an impossible length", "AAAAA"],
    ["a non-string", 42 as unknown as string],
  ])("%s is a format failure", async (_, s) => {
    expect(await failure(() => unb64uMax(s, 16))).toBe("format");
  });
});
