import { expect, test } from "vitest";
import { probeSync } from "./probe";

const pair = () =>
  crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as Promise<CryptoKeyPair>;

test("true when the keys survive the round trip", async () => {
  expect(await probeSync({ roundTrip: async (k) => k })).toBe(true);
});

test("false when the round trip throws", async () => {
  const roundTrip = async () => {
    throw new DOMException("blocked", "SecurityError");
  };
  expect(await probeSync({ roundTrip })).toBe(false);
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
