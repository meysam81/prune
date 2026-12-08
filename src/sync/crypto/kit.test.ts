import { describe, test, expect, vi } from "vitest";
import { signSeedOf } from "./keys";
import { randomBytes } from "./bytes";
import { formatKit, isKitCode, kitGroup, newKitSecret, normaliseKit, parseKit } from "./kit";
import { seeded, seq } from "./test-helpers";

const CODE = "000G40R-40M30E2-09185GR-38E1WM9"; // secret 00 01 … 0f
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUP = "[0-9A-HJKMNP-TV-Z]{7}";
const FORMAT = new RegExp(`^${GROUP}-${GROUP}-${GROUP}-${GROUP}$`);

describe("formatKit", () => {
  test("the frozen vector: 26 characters for the bits, then 2 check characters", async () => {
    expect(await formatKit(seq(16))).toBe(CODE);
  });

  test("only a 16-byte secret has a code", async () => {
    await expect(formatKit(seq(15))).rejects.toThrow(RangeError);
  });

  test("newKitSecret is 16 random bytes", async () => {
    expect(await newKitSecret()).toHaveLength(16);
    expect(await newKitSecret()).not.toEqual(await newKitSecret());
  });
});

describe("parseKit", () => {
  test.each([
    ["as printed", CODE],
    ["lower case", CODE.toLowerCase()],
    ["spaces between groups", "000G40R 40M30E2 09185GR 38E1WM9"],
    ["a trailing newline", `${CODE}\n`],
    ["dashes anywhere", "000-G40R40M-30E2-0918-5GR38E1WM9"],
    ["no dashes", "000G40R40M30E209185GR38E1WM9"],
    ["O for 0, I and L for 1", "OOOG4OR-4OM3OE2-O9I85GR-38ELWM9"],
    ["tabs and CRLF between groups", "000G40R\t40M30E2\r\n09185GR\t38E1WM9\r\n"],
  ])("accepts the code %s", async (_, text) => {
    expect(await parseKit(text)).toEqual({ ok: true, secret: seq(16) });
  });

  test.each([
    ["27 characters", CODE.slice(0, -1), "length"],
    ["29 characters", `${CODE}0`, "length"],
    ["nothing", "", "length"],
    ["a U", `U${CODE.slice(1)}`, "chars"],
    // The kit grammar folds ASCII case, spaces and dashes only: no Unicode case or space rules.
    ["no-break spaces between groups", CODE.replace(/-/g, "\u00A0"), "chars"],
    ["ideographic spaces between groups", CODE.replace(/-/g, "\u3000"), "chars"],
    ["a dotless i for 1", CODE.replace(/1/g, "\u0131"), "chars"],
    ["a sharp s", `\u00DF${CODE.slice(1)}`, "chars"],
    ["one character changed", `1${CODE.slice(1)}`, "check"],
    // W (11100) to X (11101) keeps the secret's bytes and so its check characters:
    // only the rule that the 2 pad bits are zero refuses it.
    ["a non-zero pad bit", "000G40R-40M30E2-09185GR-38E1XM9", "check"],
  ])("refuses %s", async (_, text, reason) => {
    expect(await parseKit(text)).toEqual({ ok: false, reason });
  });

  test("500 random secrets round-trip through the printed form", async () => {
    const bytes = seeded(1);
    for (let i = 0; i < 500; i++) {
      const secret = bytes(16);
      const code = await formatKit(secret);
      expect(code).toMatch(FORMAT);
      expect(await parseKit(code)).toEqual({ ok: true, secret });
    }
  });

  // The check is 10 bits of SHA-256 (frozen with the kit format), so it misses about
  // 1 in 1,024 typos in the data characters; such a code parses to another secret and
  // its sign-in shows the generic sign-in error. A typo in a check character or in the
  // pad bits is always caught. The owner chose this over a new check algorithm.
  test("single-character typos in 20 codes: check and pad typos always caught, data typos 99%+", async () => {
    const bytes = seeded(2);
    const missed: string[] = [];
    let dataTypos = 0;
    let dataAccepted = 0;
    for (let k = 0; k < 20; k++) {
      const code = normaliseKit(await formatKit(bytes(16)));
      for (let i = 0; i < code.length; i++) {
        for (const c of ALPHABET) {
          if (c === code[i]) continue;
          const typo = code.slice(0, i) + c + code.slice(i + 1);
          const accepted = (await parseKit(typo)).ok;
          const padTypo = i === 25 && (ALPHABET.indexOf(c) & 0b11) !== 0;
          if (i >= 26 || padTypo) {
            if (accepted) missed.push(typo);
          } else {
            dataTypos++;
            if (accepted) dataAccepted++;
          }
        }
      }
    }
    expect(missed).toEqual([]);
    expect(dataTypos).toBe(20 * (25 * 31 + 7));
    expect(dataAccepted / dataTypos).toBeLessThan(0.01);
  });
});

describe("helpers", () => {
  test("normaliseKit folds case, spaces, dashes and look-alike letters", () => {
    expect(normaliseKit(" ooo g4-or\n")).toBe("000G40R");
    expect(normaliseKit("i-L-l")).toBe("111");
    expect(normaliseKit("\u0131\u00DF\u00A0")).toBe("\u0131\u00DF\u00A0"); // left for parseKit to refuse
  });

  test("kitGroup picks one group of seven, from any spelling of the code", () => {
    expect(kitGroup(CODE, 1)).toBe("000G40R");
    expect(kitGroup(CODE, 3)).toBe("09185GR");
    expect(kitGroup(CODE, 4)).toBe("38E1WM9");
    expect(kitGroup(CODE.toLowerCase().replace(/-/g, " "), 2)).toBe("40M30E2");
  });

  test("isKitCode is true only for a code that parses", async () => {
    expect(await isKitCode(CODE)).toBe(true);
    expect(await isKitCode(`1${CODE.slice(1)}`)).toBe(false);
    expect(await isKitCode("hello")).toBe(false);
  });
});

describe("generated kits avoid seeds that WebKit refuses", () => {
  // Some engines refuse an Ed25519 PKCS#8 key whose seed starts with a zero byte, so a kit
  // whose derived signing seed starts with 0x00 is never issued.
  async function zeroSeedSecret(): Promise<Uint8Array<ArrayBuffer>> {
    for (let i = 0; i < 100_000; i++) {
      const s = randomBytes(16);
      if ((await signSeedOf(s))[0] === 0) return s;
    }
    throw new Error("no zero-seed secret found");
  }

  test("a draw whose seed starts with 0x00 is discarded and drawn again", async () => {
    const bad = await zeroSeedSecret();
    const good = seq(16, 1);
    expect((await signSeedOf(good))[0]).not.toBe(0);
    const draws = [bad, good];
    const random = vi.fn(() => draws.shift()!);
    expect(await newKitSecret({ random })).toEqual(good);
    expect(random).toHaveBeenCalledTimes(2);
  });

  test("a broken random source fails loudly instead of spinning", async () => {
    const bad = await zeroSeedSecret();
    const random = vi.fn(() => bad);
    await expect(newKitSecret({ random })).rejects.toThrow();
    expect(random.mock.calls.length).toBeLessThanOrEqual(64);
  });

  test("2,000 generated kits never derive a zero-first-byte seed", async () => {
    for (let i = 0; i < 2000; i++) {
      expect((await signSeedOf(await newKitSecret()))[0]).not.toBe(0);
    }
  }, 60_000);
});
