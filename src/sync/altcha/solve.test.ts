import { describe, expect, it, vi } from "vitest";
import fixture from "./fixture.json";
import { startAltcha } from "./client";
import { keyMatchesPrefix, solveAltcha, type AltchaChallenge } from "./solve";

const challenge = fixture.challenge as AltchaChallenge;

function decode(payload: string) {
  return JSON.parse(atob(payload)) as {
    challenge: AltchaChallenge;
    solution: { counter: number; derivedKey: string };
  };
}

describe("solveAltcha", () => {
  it("solves the frozen fixture and echoes the challenge untouched", async () => {
    const payload = await solveAltcha(challenge);
    expect(payload).not.toBeNull();
    const out = decode(payload!);
    expect(out.solution.counter).toBe(fixture.counter);
    expect(out.solution.derivedKey).toBe(fixture.derivedKey);
    expect(out.challenge).toEqual(challenge);
  });

  it("returns null when aborted", async () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(await solveAltcha(challenge, { signal: ctl.signal })).toBeNull();
  });

  it("rejects any algorithm but PBKDF2/SHA-256", async () => {
    const c = { ...challenge, parameters: { ...challenge.parameters, algorithm: "PBKDF2/SHA-512" } };
    await expect(solveAltcha(c)).rejects.toThrow("unsupported");
  });
});

describe("keyMatchesPrefix", () => {
  it("matches whole bytes, half bytes and uppercase prefixes", () => {
    expect(keyMatchesPrefix(Uint8Array.of(0x00, 0xff), "00")).toBe(true);
    expect(keyMatchesPrefix(Uint8Array.of(0x01, 0xff), "00")).toBe(false);
    expect(keyMatchesPrefix(Uint8Array.of(0x0f), "0")).toBe(true);
    expect(keyMatchesPrefix(Uint8Array.of(0x1f), "0")).toBe(false);
    expect(keyMatchesPrefix(Uint8Array.of(0xab), "AB")).toBe(true);
  });
});

describe("startAltcha", () => {
  const noWorker = { makeWorker: () => null };

  it("falls back to the main thread without a worker", async () => {
    const job = startAltcha(async () => challenge, noWorker);
    expect(decode(await job.result()).solution.counter).toBe(fixture.counter);
  });

  it("falls back when the worker errors", async () => {
    const fake = {
      onmessage: null as unknown,
      onerror: null as null | (() => void),
      postMessage() {
        queueMicrotask(() => this.onerror?.());
      },
      terminate: vi.fn(),
    };
    const job = startAltcha(async () => challenge, { makeWorker: () => fake as unknown as Worker });
    expect(decode(await job.result()).solution.counter).toBe(fixture.counter);
    expect(fake.terminate).toHaveBeenCalled();
  });

  it("never judges expiry on the client", async () => {
    const expired = {
      ...challenge,
      parameters: { ...challenge.parameters, expiresAt: 1 },
    };
    const fetchChallenge = vi.fn(async () => expired);
    const job = startAltcha(fetchChallenge, noWorker);
    expect(decode(await job.result()).challenge).toEqual(expired);
    expect(fetchChallenge).toHaveBeenCalledTimes(1);
  });

  it("renew fetches exactly one new challenge", async () => {
    const fetchChallenge = vi.fn(async () => challenge);
    const job = startAltcha(fetchChallenge, noWorker);
    await job.result();
    expect(fetchChallenge).toHaveBeenCalledTimes(1);
    expect(decode(await job.renew()).solution.counter).toBe(fixture.counter);
    expect(fetchChallenge).toHaveBeenCalledTimes(2);
  });

  it("re-fetches once after a failed solve and rejects after two", async () => {
    const bad = { ...challenge, parameters: { ...challenge.parameters, algorithm: "x" } };
    const once = vi.fn().mockResolvedValueOnce(bad).mockResolvedValue(challenge);
    const recovered = startAltcha(once, noWorker);
    expect(decode(await recovered.result()).solution.counter).toBe(fixture.counter);
    expect(once).toHaveBeenCalledTimes(2);

    const twice = vi.fn(async () => bad);
    const failed = startAltcha(twice, noWorker);
    await expect(failed.result()).rejects.toThrow("altcha");
    expect(twice).toHaveBeenCalledTimes(2);
  });
});
