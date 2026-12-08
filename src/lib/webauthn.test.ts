import { describe, test, expect, vi, afterEach } from "vitest";
import {
  abortBackground,
  capabilities,
  ceremony,
  createCredential,
  createInBackground,
  decodeBase64url,
  encodeBase64url,
  getCredential,
  isAlreadyRegistered,
  isCancelled,
  isSupported,
  signalCurrentUserDetails,
  signalUnknownCredential,
  stripPrf,
  toBegun,
  usableUntil,
  withPrfInput,
  type Begun,
} from "./webauthn";
import { fakePasskey, hmacSha256, installWebAuthn } from "./webauthn.test-helpers";

const bytes = (...b: number[]) => new Uint8Array(b);
const domError = (name: string) => new DOMException("x", name);

/** Installs WebAuthn: the class (with any static helpers) and the container. */
function install(
  statics: Record<string, unknown>,
  credentials: { create?: unknown; get?: unknown },
) {
  vi.stubGlobal(
    "PublicKeyCredential",
    Object.assign(function PKC() {}, statics),
  );
  vi.stubGlobal("navigator", { credentials });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const CREATION = {
  challenge: "AAEC",
  rp: { id: "prune.example", name: "Prune" },
  user: { id: "-_8", name: "u@x.com", displayName: "U" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  excludeCredentials: [{ type: "public-key", id: "AQ" }],
  timeout: 300000,
};
const REQUEST = {
  challenge: "AAEC",
  allowCredentials: [{ type: "public-key", id: "Ag" }],
  timeout: 300000,
};
const begun = (options: unknown, mediation: "" | "conditional" = ""): Begun => ({
  flowId: "f1",
  options,
  mediation,
});

describe("base64url codec", () => {
  test("round-trips bytes, padding lengths and the URL-safe alphabet", () => {
    for (const input of [
      bytes(),
      bytes(0),
      bytes(0, 1),
      bytes(0, 1, 2),
      bytes(251, 255, 191),
      Uint8Array.from({ length: 64 }, (_, i) => (i * 37) % 256),
    ]) {
      const text = encodeBase64url(input);
      expect(text).not.toMatch(/[+/=]/);
      expect(new Uint8Array(decodeBase64url(text))).toEqual(input);
    }
    expect(encodeBase64url(bytes(251, 255, 191))).toBe("-_-_");
  });

  test("reads padded and standard base64 too", () => {
    expect(new Uint8Array(decodeBase64url("AAE="))).toEqual(bytes(0, 1));
    expect(new Uint8Array(decodeBase64url("+/+/"))).toEqual(bytes(251, 255, 191));
  });

  test("encodes an ArrayBuffer and a view of part of one", () => {
    const buf = bytes(9, 0, 1, 9).buffer;
    expect(encodeBase64url(buf)).toBe("CQABCQ");
    expect(encodeBase64url(new Uint8Array(buf, 1, 2))).toBe("AAE");
  });
});

describe("toBegun", () => {
  test("maps the wire and leaves mediation to the caller", () => {
    expect(toBegun({ flowId: "f", options: { a: 1 } })).toEqual({
      flowId: "f",
      options: { a: 1 },
      mediation: "",
    });
  });
});

describe("isCancelled", () => {
  test("is true for a dismissed or aborted prompt only", () => {
    expect(isCancelled(domError("NotAllowedError"))).toBe(true);
    expect(isCancelled(domError("AbortError"))).toBe(true);
    expect(isCancelled(domError("InvalidStateError"))).toBe(false);
    expect(isCancelled(new Error("boom"))).toBe(false);
    expect(isCancelled(null)).toBe(false);
  });

  test("names an authenticator that is already registered", () => {
    expect(isAlreadyRegistered(domError("InvalidStateError"))).toBe(true);
    expect(isAlreadyRegistered(domError("NotAllowedError"))).toBe(false);
  });
});

describe("support and capabilities", () => {
  test("reports nothing without WebAuthn", async () => {
    expect(isSupported()).toBe(false);
    await expect(capabilities()).resolves.toEqual({
      webauthn: false,
      conditionalGet: false,
      conditionalCreate: false,
      signal: false,
    });
  });

  test("reads getClientCapabilities when present", async () => {
    install(
      {
        getClientCapabilities: () =>
          Promise.resolve({
            conditionalGet: true,
            conditionalCreate: true,
            signalAllAcceptedCredentials: true,
          }),
      },
      { create: vi.fn(), get: vi.fn() },
    );
    expect(isSupported()).toBe(true);
    await expect(capabilities()).resolves.toEqual({
      webauthn: true,
      conditionalGet: true,
      conditionalCreate: true,
      signal: true,
    });
  });

  test("falls back to isConditionalMediationAvailable and the signal method", async () => {
    install(
      {
        isConditionalMediationAvailable: () => Promise.resolve(true),
        signalAllAcceptedCredentials: () => Promise.resolve(),
      },
      { create: vi.fn(), get: vi.fn() },
    );
    await expect(capabilities()).resolves.toEqual({
      webauthn: true,
      conditionalGet: true,
      conditionalCreate: false,
      signal: true,
    });
  });

  test("falls back when getClientCapabilities throws", async () => {
    install(
      { getClientCapabilities: () => Promise.reject(new Error("nope")) },
      { create: vi.fn(), get: vi.fn() },
    );
    await expect(capabilities()).resolves.toMatchObject({
      webauthn: true,
      conditionalGet: false,
    });
  });
});

describe("createCredential", () => {
  test("uses the browser's JSON parser and the credential's toJSON when present", async () => {
    const parsed = { parsed: true };
    const parseCreationOptionsFromJSON = vi.fn(() => parsed);
    const json = { id: "c1", type: "public-key" };
    const create = vi.fn().mockResolvedValue({ toJSON: () => json });
    install({ parseCreationOptionsFromJSON }, { create });

    await expect(createCredential(begun(CREATION))).resolves.toEqual({
      json,
      prf: null,
      prfEnabled: false,
    });
    expect(parseCreationOptionsFromJSON).toHaveBeenCalledWith(CREATION);
    expect(create).toHaveBeenCalledWith({ publicKey: parsed });
  });

  test("passes the conditional mediation and the signal only when given", async () => {
    const create = vi.fn().mockResolvedValue({ toJSON: () => ({}) });
    install({ parseCreationOptionsFromJSON: (o: unknown) => o }, { create });
    const signal = new AbortController().signal;

    await createCredential(begun(CREATION, "conditional"), signal);
    expect(create).toHaveBeenCalledWith({
      publicKey: CREATION,
      mediation: "conditional",
      signal,
    });
  });

  test("decodes the options and encodes the response itself without the JSON helpers", async () => {
    const create = vi.fn().mockResolvedValue({
      id: "AQI",
      rawId: bytes(1, 2).buffer,
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: bytes(3).buffer,
        attestationObject: bytes(4).buffer,
        getTransports: () => ["internal", "hybrid"],
      },
      getClientExtensionResults: () => ({ credProps: { rk: true } }),
    });
    install({}, { create });

    const out = await createCredential(begun(CREATION));

    const { publicKey } = create.mock.calls[0][0];
    expect(new Uint8Array(publicKey.challenge)).toEqual(bytes(0, 1, 2));
    expect(new Uint8Array(publicKey.user.id)).toEqual(bytes(251, 255));
    expect(new Uint8Array(publicKey.excludeCredentials[0].id)).toEqual(bytes(1));
    expect(publicKey.rp).toEqual(CREATION.rp);
    expect(publicKey.user.name).toBe("u@x.com");
    // The server's options are never mutated.
    expect(CREATION.challenge).toBe("AAEC");
    expect(out?.json).toEqual({
      id: "AQI",
      rawId: "AQI",
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: "Aw",
        attestationObject: "BA",
        transports: ["internal", "hybrid"],
      },
      clientExtensionResults: { credProps: { rk: true } },
    });
  });

  test("is null when the person dismisses the prompt", async () => {
    install(
      { parseCreationOptionsFromJSON: (o: unknown) => o },
      { create: vi.fn().mockRejectedValue(domError("NotAllowedError")) },
    );
    await expect(createCredential(begun(CREATION))).resolves.toBeNull();
  });

  test("throws any other browser refusal", async () => {
    install(
      { parseCreationOptionsFromJSON: (o: unknown) => o },
      { create: vi.fn().mockRejectedValue(domError("InvalidStateError")) },
    );
    await expect(createCredential(begun(CREATION))).rejects.toMatchObject({
      name: "InvalidStateError",
    });
  });
});

describe("getCredential", () => {
  test("uses parseRequestOptionsFromJSON when present", async () => {
    const parseRequestOptionsFromJSON = vi.fn(() => ({ parsed: 1 }));
    const get = vi.fn().mockResolvedValue({ toJSON: () => ({ id: "a" }) });
    install({ parseRequestOptionsFromJSON }, { get });

    await expect(getCredential(begun(REQUEST))).resolves.toMatchObject({
      json: { id: "a" },
    });
    expect(parseRequestOptionsFromJSON).toHaveBeenCalledWith(REQUEST);
    expect(get).toHaveBeenCalledWith({ publicKey: { parsed: 1 } });
  });

  test("decodes and encodes an assertion without the JSON helpers", async () => {
    const get = vi.fn().mockResolvedValue({
      id: "Ag",
      rawId: bytes(2).buffer,
      type: "public-key",
      authenticatorAttachment: null,
      response: {
        clientDataJSON: bytes(5).buffer,
        authenticatorData: bytes(6).buffer,
        signature: bytes(7).buffer,
        userHandle: bytes(8).buffer,
      },
      getClientExtensionResults: () => ({}),
    });
    install({}, { get });

    const out = await getCredential(begun(REQUEST));

    const { publicKey } = get.mock.calls[0][0];
    expect(new Uint8Array(publicKey.challenge)).toEqual(bytes(0, 1, 2));
    expect(new Uint8Array(publicKey.allowCredentials[0].id)).toEqual(bytes(2));
    expect(out?.json).toEqual({
      id: "Ag",
      rawId: "Ag",
      type: "public-key",
      response: {
        clientDataJSON: "BQ",
        authenticatorData: "Bg",
        signature: "Bw",
        userHandle: "CA",
      },
      clientExtensionResults: {},
    });
  });

  test("is null on an aborted prompt", async () => {
    install(
      { parseRequestOptionsFromJSON: (o: unknown) => o },
      { get: vi.fn().mockRejectedValue(domError("AbortError")) },
    );
    await expect(getCredential(begun(REQUEST))).resolves.toBeNull();
  });
});

describe("ceremony", () => {
  test("keeps the options after a cancel and reuses them without asking the server again", async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(domError("NotAllowedError"))
      .mockResolvedValue({ toJSON: () => ({ id: "a" }) });
    install({ parseRequestOptionsFromJSON: (o: unknown) => o }, { get });
    const begin = vi.fn().mockResolvedValue(begun(REQUEST));
    const c = ceremony("get");

    await expect(c.run(begin)).resolves.toBeNull();
    await expect(c.run(begin)).resolves.toMatchObject({
      begun: begun(REQUEST),
      credential: { json: { id: "a" } },
    });
    expect(begin).toHaveBeenCalledTimes(1);

    // A credential was produced: the server will consume that flow, so the
    // next run starts a new one.
    await c.run(begin);
    expect(begin).toHaveBeenCalledTimes(2);
  });

  test("asks again once the kept options are near their timeout, or after forget", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const get = vi.fn().mockRejectedValue(domError("NotAllowedError"));
    install({ parseRequestOptionsFromJSON: (o: unknown) => o }, { get });
    const begin = vi.fn().mockResolvedValue(begun({ ...REQUEST, timeout: 60_000 }));
    const c = ceremony("get");

    await c.run(begin);
    vi.advanceTimersByTime(50_000);
    await c.run(begin);
    expect(begin).toHaveBeenCalledTimes(2);

    c.forget();
    await c.run(begin);
    expect(begin).toHaveBeenCalledTimes(3);
  });

  test("names when begun options stop being usable: a margin before their timeout", () => {
    expect(usableUntil(begun({ ...REQUEST, timeout: 60_000 }), 1_000)).toBe(46_000);
    // No timeout named: the server's default flow life.
    expect(usableUntil(begun({ challenge: "AA" }), 0)).toBe(45_000);
  });

  test("drops the options on an abort, unless told an abort leaves the flow unused", async () => {
    const get = vi.fn().mockRejectedValue(domError("AbortError"));
    install({ parseRequestOptionsFromJSON: (o: unknown) => o }, { get });
    const begin = vi.fn().mockResolvedValue(begun(REQUEST));
    const aborted = AbortSignal.abort();

    const plain = ceremony("get");
    await plain.run(begin, aborted);
    expect(plain.keptUntil()).toBe(0);
    await plain.run(begin, aborted);
    expect(begin).toHaveBeenCalledTimes(2);

    const keeping = ceremony("get", { keepAborted: true });
    await keeping.run(begin, aborted);
    expect(keeping.keptUntil()).toBeGreaterThan(Date.now());
    await keeping.run(begin, aborted);
    expect(begin).toHaveBeenCalledTimes(3);
  });

  test("names when its kept options stop being usable, 0 when none or stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const get = vi.fn().mockRejectedValue(domError("NotAllowedError"));
    install({ parseRequestOptionsFromJSON: (o: unknown) => o }, { get });
    const c = ceremony("get");
    expect(c.keptUntil()).toBe(0);
    await c.run(() => Promise.resolve(begun({ ...REQUEST, timeout: 60_000 })));
    expect(c.keptUntil()).toBe(1_045_000);
    vi.setSystemTime(1_045_000);
    expect(c.keptUntil()).toBe(0);
  });

  test("runs create for a registration", async () => {
    const create = vi.fn().mockResolvedValue({ toJSON: () => ({ id: "n" }) });
    install({ parseCreationOptionsFromJSON: (o: unknown) => o }, { create });
    const out = await ceremony("create").run(() => Promise.resolve(begun(CREATION)));
    expect(out?.credential.json).toEqual({ id: "n" });
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("createInBackground", () => {
  /** A create that waits until its signal aborts it. */
  const waitsForAbort = (req: CredentialCreationOptions) =>
    new Promise((_resolve, reject) =>
      req.signal?.addEventListener("abort", () => reject(domError("AbortError"))),
    );
  const BG: Begun = {
    flowId: "bg",
    options: { challenge: "AA" },
    mediation: "",
  };
  const MODAL: Begun = {
    flowId: "m",
    options: { challenge: "BB" },
    mediation: "",
  };

  afterEach(() => abortBackground());

  test("always asks without a prompt", async () => {
    const create = vi.fn().mockResolvedValue(null);
    install({ parseCreationOptionsFromJSON: (o: unknown) => o }, { create });
    await createInBackground(BG);
    expect(create.mock.calls[0][0]).toMatchObject({ mediation: "conditional" });
    expect(create.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);
  });

  test("gives way to a ceremony the person starts, create or get", async () => {
    for (const modal of [() => createCredential(MODAL), () => getCredential(MODAL)]) {
      const create = vi.fn((req: CredentialCreationOptions & { mediation?: string }) =>
        req.mediation === "conditional" ? waitsForAbort(req) : Promise.resolve(null),
      );
      const get = vi.fn().mockResolvedValue(null);
      install(
        {
          parseCreationOptionsFromJSON: (o: unknown) => o,
          parseRequestOptionsFromJSON: (o: unknown) => o,
        },
        { create, get },
      );
      const background = createInBackground(BG);
      await modal();
      // The background create was aborted, which reads as "declined".
      await expect(background).resolves.toBeNull();
    }
  });

  test("is not ended by the sign-in page's own conditional request", async () => {
    let aborted = false;
    const create = vi.fn(
      (req: CredentialCreationOptions) =>
        new Promise(() => req.signal?.addEventListener("abort", () => (aborted = true))),
    );
    const get = vi.fn().mockResolvedValue(null);
    install(
      {
        parseCreationOptionsFromJSON: (o: unknown) => o,
        parseRequestOptionsFromJSON: (o: unknown) => o,
      },
      { create, get },
    );
    void createInBackground(BG);
    await getCredential({ ...MODAL, mediation: "conditional" });
    expect(aborted).toBe(false);
    abortBackground();
    expect(aborted).toBe(true);
  });
});

describe("signalCurrentUserDetails", () => {
  test("tells the manager the person's new name", () => {
    const signal = vi.fn().mockResolvedValue(undefined);
    install({ signalCurrentUserDetails: signal }, {});
    signalCurrentUserDetails("prune.example", "aGFuZGxl", "a@b.io", "Ada");
    expect(signal).toHaveBeenCalledWith({
      rpId: "prune.example",
      userId: "aGFuZGxl",
      name: "a@b.io",
      displayName: "Ada",
    });
  });

  test("does nothing without the API, an RP ID or a user handle, and never throws", async () => {
    const signal = vi.fn().mockRejectedValue(new Error("refused"));
    install({ signalCurrentUserDetails: signal }, {});
    signalCurrentUserDetails("", "aGFuZGxl", "a@b.io", "Ada");
    signalCurrentUserDetails("prune.example", null, "a@b.io", "Ada");
    expect(signal).not.toHaveBeenCalled();
    signalCurrentUserDetails("prune.example", "aGFuZGxl", "a@b.io", "Ada");
    await Promise.resolve();
    install({}, {});
    expect(() =>
      signalCurrentUserDetails("prune.example", "aGFuZGxl", "a@b.io", "Ada"),
    ).not.toThrow();
  });
});

describe("PRF", () => {
  const input = new Uint8Array(32).fill(7);
  const prfInputB64 = encodeBase64url(input);

  test("withPrfInput sets the input and keeps other extensions, without mutating", () => {
    const options = { ...REQUEST, extensions: { credProps: true } };
    const out = withPrfInput(options, input) as typeof options & {
      extensions: Record<string, unknown>;
    };
    expect(out.extensions).toEqual({
      credProps: true,
      prf: { eval: { first: prfInputB64 } },
    });
    expect(options.extensions).toEqual({ credProps: true });
    expect((withPrfInput(REQUEST, input) as { extensions: unknown }).extensions).toEqual({
      prf: { eval: { first: prfInputB64 } },
    });
  });

  test("decodes the PRF input to bytes where the browser has no JSON parser", async () => {
    const get = vi.fn().mockResolvedValue(null);
    const create = vi.fn().mockResolvedValue(null);
    install({}, { get, create });
    const withByCred = {
      ...REQUEST,
      extensions: {
        prf: {
          eval: { first: prfInputB64 },
          evalByCredential: { Ag: { first: prfInputB64, second: "AQ" } },
        },
      },
    };
    await getCredential(begun(withByCred));
    const prf = get.mock.calls[0][0].publicKey.extensions.prf;
    expect(new Uint8Array(prf.eval.first)).toEqual(input);
    expect(new Uint8Array(prf.evalByCredential.Ag.first)).toEqual(input);
    expect(new Uint8Array(prf.evalByCredential.Ag.second)).toEqual(bytes(1));
    expect(withByCred.extensions.prf.eval.first).toBe(prfInputB64);

    await createCredential(begun(withPrfInput(CREATION, input)));
    const created = create.mock.calls[0][0].publicKey.extensions.prf;
    expect(new Uint8Array(created.eval.first)).toEqual(input);
  });

  test("getCredential returns the authenticator's PRF output; its json carries none", async () => {
    const key = fakePasskey();
    installWebAuthn(key.credentials);

    const got = await getCredential(begun(withPrfInput(REQUEST, input)));
    expect(got?.prf).toEqual(key.prfFor(input));
    expect(got?.prfEnabled).toBe(true);

    const json = got?.json as { clientExtensionResults: Record<string, unknown> };
    expect("prf" in json.clientExtensionResults).toBe(false);
    expect(json).toMatchObject({ id: key.credentialId, type: "public-key" });
  });

  test("the json keeps other extension results and drops the HMAC secrets", async () => {
    const create = vi.fn().mockResolvedValue({
      toJSON: () => ({
        id: "c",
        clientExtensionResults: {
          credProps: { rk: true },
          prf: { enabled: true, results: { first: "AA" } },
          hmacCreateSecret: true,
          hmacGetSecret: { output1: "AA" },
        },
      }),
    });
    install({ parseCreationOptionsFromJSON: (o: unknown) => o }, { create });
    const made = await createCredential(begun(CREATION));
    expect(made?.json).toEqual({
      id: "c",
      clientExtensionResults: { credProps: { rk: true } },
    });
  });

  test("the hand-built json (no toJSON) carries no PRF output either", async () => {
    const first = new Uint8Array(32).fill(5).buffer;
    const get = vi.fn().mockResolvedValue({
      id: "Ag",
      rawId: bytes(2).buffer,
      type: "public-key",
      response: {
        clientDataJSON: bytes(5).buffer,
        authenticatorData: bytes(6).buffer,
        signature: bytes(7).buffer,
      },
      getClientExtensionResults: () => ({
        credProps: { rk: true },
        prf: { results: { first } },
      }),
    });
    install({}, { get });
    const got = await getCredential(begun(REQUEST));
    expect(got?.prf).toEqual(new Uint8Array(first));
    expect(got?.json).toMatchObject({ clientExtensionResults: { credProps: { rk: true } } });
    const json = got?.json as { clientExtensionResults: object };
    expect("prf" in json.clientExtensionResults).toBe(false);
  });

  test("an enabled PRF with no result gives no bytes but prfEnabled", async () => {
    const create = vi.fn().mockResolvedValue({
      toJSON: () => ({ id: "c", clientExtensionResults: { prf: { enabled: true } } }),
      getClientExtensionResults: () => ({ prf: { enabled: true } }),
    });
    install({ parseCreationOptionsFromJSON: (o: unknown) => o }, { create });
    const made = await createCredential(begun(CREATION));
    expect(made?.prf).toBeNull();
    expect(made?.prfEnabled).toBe(true);
  });

  test("the PRF salt is SHA-256 of the label, in base64url", async () => {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("prune/v1/prf")),
    );
    const out = withPrfInput(REQUEST, digest) as {
      extensions: { prf: { eval: { first: string } } };
    };
    expect(out.extensions.prf.eval.first).toBe("19F0m70zY9yt71UCrQL6xBiOABjTUZyv43tgmU-2IPI");
  });

  test("the fake's HMAC-SHA-256 matches RFC 4231 test case 2", () => {
    const enc = new TextEncoder();
    const hex = Array.from(
      hmacSha256(enc.encode("Jefe"), enc.encode("what do ya want for nothing?")),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    expect(hex).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });

  test("returns the same output for the same input, and another for another", async () => {
    const key = fakePasskey();
    installWebAuthn(key.credentials);
    const a = await getCredential(begun(withPrfInput(REQUEST, input)));
    const b = await getCredential(begun(withPrfInput(REQUEST, input)));
    const c = await getCredential(begun(withPrfInput(REQUEST, new Uint8Array(32).fill(8))));
    expect(a?.prf).toEqual(b?.prf);
    expect(c?.prf).not.toEqual(a?.prf);
  });

  test("create reads the PRF result of a capable authenticator", async () => {
    const key = fakePasskey();
    installWebAuthn(key.credentials);
    const made = await createCredential(begun(withPrfInput(CREATION, input)));
    expect(made?.prf).toEqual(key.prfFor(input));
    expect(made?.prfEnabled).toBe(true);
  });

  test("create with a PRF-less authenticator has no PRF", async () => {
    installWebAuthn(fakePasskey({ prf: false }).credentials);
    const made = await createCredential(begun(withPrfInput(CREATION, input)));
    expect(made?.prf).toBeNull();
    expect(made?.prfEnabled).toBe(false);
  });

  test("reads the PRF from the live credential when toJSON drops it", async () => {
    const first = new Uint8Array(32).fill(3).buffer;
    const create = vi.fn().mockResolvedValue({
      toJSON: () => ({ id: "c", clientExtensionResults: {} }),
      getClientExtensionResults: () => ({
        prf: { enabled: true, results: { first } },
      }),
    });
    install({ parseCreationOptionsFromJSON: (o: unknown) => o }, { create });
    const made = await createCredential(begun(CREATION));
    expect(made?.prf).toEqual(new Uint8Array(first));
    expect(made?.prfEnabled).toBe(true);
  });

  test("stripPrf removes PRF output and the HMAC secrets, and nothing else", () => {
    const json = {
      id: "c",
      clientExtensionResults: {
        prf: { enabled: true, results: { first: "AA" } },
        hmacCreateSecret: true,
        hmacGetSecret: { output1: "AA" },
        credProps: { rk: true },
      },
    };
    const copy = structuredClone(json);
    expect(stripPrf(json)).toEqual({
      id: "c",
      clientExtensionResults: { credProps: { rk: true } },
    });
    expect(json).toEqual(copy);
    expect(stripPrf({ id: "c" })).toEqual({ id: "c" });
    expect(stripPrf(null)).toBeNull();
  });
});

describe("signalUnknownCredential", () => {
  test("tells the browser the credential is gone", () => {
    const signal = vi.fn().mockResolvedValue(undefined);
    install({ signalUnknownCredential: signal }, {});
    signalUnknownCredential("prune.example", "Y3JlZA");
    expect(signal).toHaveBeenCalledWith({
      rpId: "prune.example",
      credentialId: "Y3JlZA",
    });
  });

  test("is a no-op without the API and swallows a failing one", async () => {
    install({}, {});
    expect(() => signalUnknownCredential("prune.example", "x")).not.toThrow();
    install({ signalUnknownCredential: vi.fn().mockRejectedValue(new Error("no")) }, {});
    expect(() => signalUnknownCredential("prune.example", "x")).not.toThrow();
    install(
      {
        signalUnknownCredential: () => {
          throw new Error("sync");
        },
      },
      {},
    );
    expect(() => signalUnknownCredential("prune.example", "x")).not.toThrow();
    await Promise.resolve();
  });
});
