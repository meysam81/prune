import { expect, test, vi } from "vitest";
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

test("false when generating an Ed25519 key is not supported", async () => {
  const generate = async () => {
    throw new DOMException("no", "NotSupportedError");
  };
  expect(await probeSync({ generate })).toBe(false);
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
