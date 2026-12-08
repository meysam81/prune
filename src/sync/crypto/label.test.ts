import { describe, test, expect, vi, afterEach } from "vitest";
import { decodeBase64url } from "../../lib/webauthn";
import { b64u, unb64u, utf8 } from "./bytes";
import { newDek } from "./keys";
import { LABEL_MAX_BYTES, UNKNOWN_DEVICE, clampLabel, openLabel, sealLabel } from "./label";
import { flipped } from "./test-helpers";

// The real decoder, wrapped so a test can prove a field was never decoded.
vi.mock("../../lib/webauthn", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/webauthn")>();
  return { ...real, decodeBase64url: vi.fn(real.decodeBase64url) };
});

afterEach(() => vi.clearAllMocks());

const ACCOUNT = "0J8K4Z7XQ2M3R";
const KID = "Y1VMKYAGF4BYJE1J8N8V8HNX9W";
const CURRENT = { kid: KID, kgen: 1 };
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("seal and open", () => {
  test("round trip", async () => {
    const dek = await newDek();
    const l = await sealLabel("Firefox on Linux", dek, ACCOUNT, KID, 1);
    expect(l).toEqual({ kid: KID, kgen: 1, n: l.n, ct: l.ct });
    expect(unb64u(l.n)).toHaveLength(12);
    expect(await openLabel(l, dek, ACCOUNT, CURRENT)).toBe("Firefox on Linux");
  });

  test("a label under another kid or kgen is an unknown device", async () => {
    const dek = await newDek();
    const l = await sealLabel("Safari on iPhone", dek, ACCOUNT, KID, 1);
    expect(UNKNOWN_DEVICE).toBe("Unknown device");
    expect(await openLabel(l, dek, ACCOUNT, { kid: "Y1VMKYAGF4BYJE1J8N8V8HNX90", kgen: 1 })).toBe(
      UNKNOWN_DEVICE,
    );
    expect(await openLabel(l, dek, ACCOUNT, { kid: KID, kgen: 2 })).toBe(UNKNOWN_DEVICE);
  });

  test("a label that fails to open under the current keys is an unknown device", async () => {
    const dek = await newDek();
    const l = await sealLabel("Chrome on Linux", dek, ACCOUNT, KID, 1);
    const bent = { ...l, ct: b64u(flipped(unb64u(l.ct), 0)) };
    expect(await openLabel(bent, dek, ACCOUNT, CURRENT)).toBe(UNKNOWN_DEVICE);
    expect(await openLabel(l, dek, "0J8K4Z7XQ2M3S", CURRENT)).toBe(UNKNOWN_DEVICE);
    expect(await openLabel(l, await newDek(), ACCOUNT, CURRENT)).toBe(UNKNOWN_DEVICE);
    expect(await openLabel({ ...l, n: "!!!!" }, dek, ACCOUNT, CURRENT)).toBe(UNKNOWN_DEVICE);
  });
});

describe("the 256-byte ciphertext cap", () => {
  test("300 ASCII characters seal to exactly 256 bytes and open as the first 240", async () => {
    const dek = await newDek();
    const text = "abcdefghij".repeat(30);
    const l = await sealLabel(text, dek, ACCOUNT, KID, 1);
    expect(unb64u(l.ct)).toHaveLength(256);
    expect(await openLabel(l, dek, ACCOUNT, CURRENT)).toBe(text.slice(0, LABEL_MAX_BYTES));
  });

  test("100 four-byte emoji clamp to 60 whole emoji, at most 256 bytes sealed", async () => {
    const dek = await newDek();
    const clamped = clampLabel("😀".repeat(100));
    expect(clamped).toBe("😀".repeat(60));
    expect(clamped).not.toContain("�");
    const l = await sealLabel("😀".repeat(100), dek, ACCOUNT, KID, 1);
    expect(unb64u(l.ct).length).toBeLessThanOrEqual(256);
    expect(await openLabel(l, dek, ACCOUNT, CURRENT)).toBe(clamped);
  });

  test("the cut never splits a surrogate pair", () => {
    const clamped = clampLabel(`a${"😀".repeat(60)}`); // 241 bytes
    expect(clamped).toBe(`a${"😀".repeat(59)}`);
    expect(clamped).not.toMatch(LONE_SURROGATE);
  });

  test("a label of exactly 240 bytes is unchanged", () => {
    expect(clampLabel("a".repeat(240))).toBe("a".repeat(240));
    const twoByte = "é".repeat(120);
    expect(utf8(twoByte)).toHaveLength(240);
    expect(clampLabel(twoByte)).toBe(twoByte);
  });

  test("trims first; empty or all-space labels clamp to an empty string", () => {
    expect(clampLabel("  Firefox on Linux \n")).toBe("Firefox on Linux");
    expect(clampLabel("")).toBe("");
    expect(clampLabel("   \t ")).toBe("");
  });
});

describe("server-sized fields are capped before they are decoded", () => {
  test.each([
    ["n", 12],
    ["ct", 256],
  ] as const)("a %s one byte over is an unknown device, never decoded", async (field, size) => {
    const dek = await newDek();
    const l = await sealLabel("Firefox on Linux", dek, ACCOUNT, KID, 1);
    const over = b64u(new Uint8Array(size + 1));
    expect(await openLabel({ ...l, [field]: over }, dek, ACCOUNT, CURRENT)).toBe(UNKNOWN_DEVICE);
    expect(decodeBase64url).not.toHaveBeenCalledWith(over);
  });
});
