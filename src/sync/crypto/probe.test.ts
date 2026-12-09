import { afterEach, expect, test, vi } from "vitest";
import { PROBE_TIMEOUT_MS, probeSync } from "./probe";

const pair = () =>
  crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as Promise<CryptoKeyPair>;

test("true when the keys survive the round trip", async () => {
  expect(await probeSync({ roundTrip: async (k) => k })).toBe(true);
});

test("unknown (null), not false, when the round trip throws: the store may only be busy", async () => {
  const roundTrip = async () => {
    throw new DOMException("blocked", "SecurityError");
  };
  expect(await probeSync({ generate: pair, roundTrip })).toBeNull();
});

test("false when the keys cannot be stored at all", async () => {
  const roundTrip = async () => {
    throw new DOMException("no", "DataCloneError");
  };
  expect(await probeSync({ generate: pair, roundTrip })).toBe(false);
});

afterEach(() => vi.restoreAllMocks());

const err = (name: string) => new DOMException("x", name);
const same = (k: CryptoKeyPair) => Promise.resolve(k);

/** A generate that throws `name` for the first `times` calls, then works. */
function flaky(name: string, times: number) {
  let n = 0;
  return vi.fn(async () => {
    if (n++ < times) throw err(name);
    return pair();
  });
}

test.each(["NotSupportedError", "SyntaxError"])(
  "false after one call when generateKey answers %s (no Ed25519 here)",
  async (name) => {
    const generate = flaky(name, 99);
    expect(await probeSync({ generate, roundTrip: same })).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
  },
);

test("an OperationError from generateKey once is retried inside the probe: true", async () => {
  const generate = flaky("OperationError", 1);
  expect(await probeSync({ generate, roundTrip: same })).toBe(true);
  expect(generate).toHaveBeenCalledTimes(2);
});

test("an OperationError from generateKey three times is unknown (null), not a no", async () => {
  const generate = flaky("OperationError", 99);
  expect(await probeSync({ generate, roundTrip: same })).toBeNull();
  expect(generate).toHaveBeenCalledTimes(3);
});

test("false when crypto.subtle is missing", async () => {
  vi.stubGlobal("crypto", {});
  try {
    expect(await probeSync({ roundTrip: same })).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("sign: NotSupportedError is false after one call", async () => {
  const sign = vi.spyOn(crypto.subtle, "sign").mockRejectedValue(err("NotSupportedError"));
  expect(await probeSync({ generate: pair, roundTrip: same })).toBe(false);
  expect(sign).toHaveBeenCalledTimes(1);
});

test("sign: an OperationError once is retried and the probe says true", async () => {
  const real = crypto.subtle.sign.bind(crypto.subtle);
  const sign = vi
    .spyOn(crypto.subtle, "sign")
    .mockRejectedValueOnce(err("OperationError"))
    .mockImplementation(real);
  expect(await probeSync({ generate: pair, roundTrip: same })).toBe(true);
  expect(sign).toHaveBeenCalledTimes(2);
});

test("sign: an OperationError three times is unknown (null)", async () => {
  const sign = vi.spyOn(crypto.subtle, "sign").mockRejectedValue(err("OperationError"));
  expect(await probeSync({ generate: pair, roundTrip: same })).toBeNull();
  expect(sign).toHaveBeenCalledTimes(3);
});

test("verify: an OperationError three times is unknown (null)", async () => {
  vi.spyOn(crypto.subtle, "verify").mockRejectedValue(err("OperationError"));
  expect(await probeSync({ generate: pair, roundTrip: same })).toBeNull();
});

test("false when the key pair that comes back cannot sign", async () => {
  const roundTrip = async (k: CryptoKeyPair) => ({
    privateKey: k.publicKey,
    publicKey: k.publicKey,
  });
  expect(await probeSync({ generate: pair, roundTrip })).toBe(false);
});

test("false, without throwing, where IndexedDB is missing (the default round trip)", async () => {
  expect(typeof indexedDB).toBe("undefined");
  expect(await probeSync()).toBe(false);
});

test("false when the round-tripped keys do not verify each other's signature", async () => {
  const [a, b] = await Promise.all([pair(), pair()]);
  const roundTrip = async () => ({ privateKey: a.privateKey, publicKey: b.publicKey });
  expect(await probeSync({ generate: pair, roundTrip })).toBe(false);
});

test("unknown (null) after a few seconds when the store never answers", async () => {
  vi.useFakeTimers();
  try {
    const roundTrip = () => new Promise<CryptoKeyPair>(() => undefined);
    const result = probeSync({ generate: pair, roundTrip });
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS - 1);
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
