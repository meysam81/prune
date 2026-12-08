import { afterEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => vi.restoreAllMocks());

describe("solveAltcha", () => {
  it("solves the frozen fixture and echoes the challenge untouched", async () => {
    const payload = await solveAltcha(challenge);
    expect(payload).not.toBeNull();
    const out = decode(payload!);
    expect(out.solution.counter).toBe(fixture.counter);
    expect(out.solution.derivedKey).toBe(fixture.derivedKey);
    expect(out.challenge).toEqual(challenge);
  });

  it("yields to the event loop every 25 derivations, not before", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const seen: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      seen.push(derive.mock.calls.length);
      return real(fn, ms);
    }) as typeof setTimeout);
    await solveAltcha(challenge);
    expect(seen).toEqual([25, 50, 75, 100, 125, 150, 175]);
  });

  it("stops deriving at the loop top once aborted", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const ctl = new AbortController();
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      ctl.abort();
      return real(fn, ms);
    }) as typeof setTimeout);
    expect(await solveAltcha(challenge, { signal: ctl.signal })).toBeNull();
    expect(derive).toHaveBeenCalledTimes(25);
  });

  it("returns null when aborted", async () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(await solveAltcha(challenge, { signal: ctl.signal })).toBeNull();
  });

  it("rejects a non-hex or over-long keyPrefix before deriving anything", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    for (const keyPrefix of ["zz", "0x", "0".repeat(65)]) {
      const c = { ...challenge, parameters: { ...challenge.parameters, keyPrefix } };
      await expect(solveAltcha(c)).rejects.toThrow("unsupported");
    }
    expect(derive).not.toHaveBeenCalled();
    derive.mockRestore();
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

  function fakeWorker() {
    return {
      onmessage: null as null | ((e: { data: unknown }) => void),
      onerror: null as null | (() => void),
      onmessageerror: null as null | (() => void),
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
  }

  it("uses a worker's payload without solving on the main thread", async () => {
    const fake = fakeWorker();
    fake.postMessage.mockImplementation(() =>
      queueMicrotask(() => fake.onmessage?.({ data: { type: "done", payload: "from-worker" } })),
    );
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const job = startAltcha(async () => challenge, { makeWorker: () => fake as unknown as Worker });
    expect(await job.result()).toBe("from-worker");
    expect(derive).not.toHaveBeenCalled();
    expect(fake.terminate).toHaveBeenCalled();
  });

  it("falls back once when the worker reports a messageerror", async () => {
    const fake = fakeWorker();
    fake.postMessage.mockImplementation(() => queueMicrotask(() => fake.onmessageerror?.()));
    const job = startAltcha(async () => challenge, { makeWorker: () => fake as unknown as Worker });
    expect(decode(await job.result()).solution.counter).toBe(fixture.counter);
  });

  it("cancel terminates the worker and rejects the result", async () => {
    const fake = fakeWorker();
    const job = startAltcha(async () => challenge, { makeWorker: () => fake as unknown as Worker });
    await vi.waitFor(() => expect(fake.postMessage).toHaveBeenCalled());
    job.cancel();
    await expect(job.result()).rejects.toThrow("altcha");
    expect(fake.terminate).toHaveBeenCalled();
    expect(fake.postMessage).toHaveBeenCalledWith({ type: "cancel" });
  });

  it("cancel stops the main-thread solve before it finds a key", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const real = globalThis.setTimeout;
    let job: ReturnType<typeof startAltcha> | undefined;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      job?.cancel();
      return real(fn, ms);
    }) as typeof setTimeout);
    job = startAltcha(async () => challenge, noWorker);
    await expect(job.result()).rejects.toThrow("altcha");
    expect(derive).toHaveBeenCalledTimes(25);
  });

  it("renew does not retry when its solve fails", async () => {
    const bad = { ...challenge, parameters: { ...challenge.parameters, algorithm: "x" } };
    const fetchChallenge = vi.fn().mockResolvedValueOnce(challenge).mockResolvedValue(bad);
    const job = startAltcha(fetchChallenge, noWorker);
    await job.result();
    await expect(job.renew()).rejects.toThrow("altcha");
    expect(fetchChallenge).toHaveBeenCalledTimes(2);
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
