import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./fixture.json";
import { startAltcha } from "./client";
import { AltchaError, keyMatchesPrefix, solveAltcha, type AltchaChallenge } from "./solve";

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

  const withParams = (over: Record<string, unknown>): AltchaChallenge => ({
    ...challenge,
    parameters: { ...challenge.parameters, ...over },
  });

  it("refuses a hostile challenge before any work starts", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    const hostile = withParams({ cost: 1e9, keyPrefix: "0".repeat(16) });
    await expect(solveAltcha(hostile)).rejects.toMatchObject({ reason: "unsupported" });
    expect(derive).not.toHaveBeenCalled();
    expect(importKey).not.toHaveBeenCalled();
  });

  it.each([
    ["cost 50,001", { cost: 50_001 }],
    ["cost 0", { cost: 0 }],
    ["a fractional cost", { cost: 1000.5 }],
    ["keyLength 33", { keyLength: 33 }],
    ["keyLength 16", { keyLength: 16 }],
    ["a 3-character prefix", { keyPrefix: "000" }],
    ["a non-hex prefix", { keyPrefix: "zz" }],
    ["a 65-character nonce", { nonce: "a".repeat(65) }],
    ["an odd-length nonce", { nonce: "abc" }],
    ["a 66-character salt", { salt: "a".repeat(66) }],
    ["an odd-length salt", { salt: "abc" }],
    ["another algorithm", { algorithm: "PBKDF2/SHA-512" }],
  ])("refuses %s as unsupported with no derivation", async (_, over) => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const err = await solveAltcha(withParams(over)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AltchaError);
    expect((err as AltchaError).reason).toBe("unsupported");
    expect(derive).not.toHaveBeenCalled();
  });

  it("accepts the caps themselves: cost 50,000, keyLength 32, prefix of 2", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const ctl = new AbortController();
    ctl.abort();
    expect(
      await solveAltcha(withParams({ cost: 50_000, keyPrefix: "00" }), { signal: ctl.signal }),
    ).toBeNull();
    expect(derive).not.toHaveBeenCalled();
  });

  it("throws deadline when the clock passes 60 s, not at exactly 60 s", async () => {
    const reading = (second: number) => {
      const t = [0, second];
      let i = 0;
      return () => t[Math.min(i++, 1)]!;
    };
    await expect(solveAltcha(challenge, { now: reading(61_000) })).rejects.toMatchObject({
      reason: "deadline",
    });
    expect(await solveAltcha(challenge, { now: reading(60_000) })).not.toBeNull();
  });

  it("gives up after exactly 4,096 derivations", async () => {
    const derive = vi
      .spyOn(crypto.subtle, "deriveBits")
      .mockImplementation(async () => new Uint8Array(32).fill(0xff).buffer);
    await expect(solveAltcha(challenge)).rejects.toMatchObject({ reason: "exhausted" });
    expect(derive).toHaveBeenCalledTimes(4096);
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
  function fakeWorker() {
    return {
      onmessage: null as null | ((e: { data: unknown }) => void),
      onerror: null as null | (() => void),
      onmessageerror: null as null | (() => void),
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
  }
  const asWorker = (w: ReturnType<typeof fakeWorker>) => () => w as unknown as Worker;
  const reply = (w: ReturnType<typeof fakeWorker>, data: unknown) =>
    w.postMessage.mockImplementation(() => queueMicrotask(() => w.onmessage?.({ data })));
  const reasonOf = (p: Promise<unknown>) =>
    p.then(
      () => "resolved",
      (e: unknown) => (e instanceof AltchaError ? e.reason : "not an AltchaError"),
    );

  it("has no main-thread fallback: no worker is a failed solve and nothing is derived", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const job = startAltcha(async () => challenge, { makeWorker: () => null });
    expect(await reasonOf(job.result())).toBe("worker");
    expect(derive).not.toHaveBeenCalled();
  });

  it("uses a worker's payload without solving on the main thread", async () => {
    const fake = fakeWorker();
    reply(fake, { type: "done", payload: "from-worker" });
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const job = startAltcha(async () => challenge, { makeWorker: asWorker(fake) });
    expect(await job.result()).toBe("from-worker");
    expect(derive).not.toHaveBeenCalled();
    expect(fake.terminate).toHaveBeenCalled();
  });

  it.each(["onerror", "onmessageerror"] as const)(
    "a worker %s is reason worker, no second solve",
    async (hook) => {
      const fake = fakeWorker();
      fake.postMessage.mockImplementation(() => queueMicrotask(() => fake[hook]?.()));
      const makeWorker = vi.fn(asWorker(fake));
      const job = startAltcha(async () => challenge, { makeWorker });
      expect(await reasonOf(job.result())).toBe("worker");
      expect(makeWorker).toHaveBeenCalledTimes(1);
      expect(fake.terminate).toHaveBeenCalled();
    },
  );

  it("a failed challenge fetch is reason fetch and keeps the original error as cause", async () => {
    const original = Object.assign(new Error("API rate_limited (429)"), { retryAfter: 30 });
    const makeWorker = vi.fn(() => null);
    const job = startAltcha(() => Promise.reject(original), { makeWorker });
    const err = await job.result().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AltchaError);
    expect((err as AltchaError).reason).toBe("fetch");
    expect((err as AltchaError).cause).toBe(original);
    expect(makeWorker).not.toHaveBeenCalled();
  });

  it("a worker that reports the deadline rejects with reason deadline after one worker", async () => {
    const fake = fakeWorker();
    reply(fake, { type: "error", message: "deadline" });
    const makeWorker = vi.fn(asWorker(fake));
    const job = startAltcha(async () => challenge, { makeWorker });
    expect(await reasonOf(job.result())).toBe("deadline");
    expect(makeWorker).toHaveBeenCalledTimes(1);
  });

  it("a worker that never answers is terminated at 70 s", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeWorker();
      const job = startAltcha(async () => challenge, { makeWorker: asWorker(fake) });
      const settled = reasonOf(job.result());
      await vi.advanceTimersByTimeAsync(69_999);
      expect(fake.terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled).toBe("worker");
      expect(fake.terminate).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancel terminates the worker and rejects the result as cancelled", async () => {
    const fake = fakeWorker();
    const job = startAltcha(async () => challenge, { makeWorker: asWorker(fake) });
    await vi.waitFor(() => expect(fake.postMessage).toHaveBeenCalled());
    job.cancel();
    expect(await reasonOf(job.result())).toBe("cancelled");
    expect(fake.terminate).toHaveBeenCalled();
    expect(fake.postMessage).toHaveBeenCalledWith({ type: "cancel" });
  });

  it("renew after cancel rejects cancelled without fetching a challenge", async () => {
    const fetchChallenge = vi.fn(async () => challenge);
    const fake = fakeWorker();
    const job = startAltcha(fetchChallenge, { makeWorker: asWorker(fake) });
    await vi.waitFor(() => expect(fake.postMessage).toHaveBeenCalled());
    job.cancel();
    await reasonOf(job.result());
    expect(await reasonOf(job.renew())).toBe("cancelled");
    expect(fetchChallenge).toHaveBeenCalledTimes(1);
  });

  it("never judges expiry on the client", async () => {
    const expired = { ...challenge, parameters: { ...challenge.parameters, expiresAt: 1 } };
    const fake = fakeWorker();
    reply(fake, { type: "done", payload: "p" });
    const fetchChallenge = vi.fn(async () => expired);
    const job = startAltcha(fetchChallenge, { makeWorker: asWorker(fake) });
    expect(await job.result()).toBe("p");
    expect(fake.postMessage).toHaveBeenCalledWith({ type: "solve", challenge: expired });
    expect(fetchChallenge).toHaveBeenCalledTimes(1);
  });

  it("one automatic attempt; renew is the single retry and fetches one new challenge", async () => {
    const fetchChallenge = vi.fn(async () => challenge);
    const makeWorker = vi.fn(() => {
      const w = fakeWorker();
      reply(w, { type: "done", payload: "p" });
      return w as unknown as Worker;
    });
    const job = startAltcha(fetchChallenge, { makeWorker });
    await job.result();
    expect(fetchChallenge).toHaveBeenCalledTimes(1);
    expect(await job.renew()).toBe("p");
    expect(fetchChallenge).toHaveBeenCalledTimes(2);
  });

  it("a failed first solve is not retried automatically", async () => {
    const fake = fakeWorker();
    reply(fake, { type: "error", message: "unsupported" });
    const fetchChallenge = vi.fn(async () => challenge);
    const job = startAltcha(fetchChallenge, { makeWorker: asWorker(fake) });
    expect(await reasonOf(job.result())).toBe("unsupported");
    expect(fetchChallenge).toHaveBeenCalledTimes(1);
  });
});
