import { vi, type Mock } from "vitest";
import { decodeBase64url, encodeBase64url } from "./webauthn";

// A WebAuthn browser for node, which has none: the PublicKeyCredential class
// with the JSON helpers (options pass through unchanged), any other statics a
// test names (isConditionalMediationAvailable, signalUnknownCredential, ...)
// and navigator.credentials. Pair every installWebAuthn with removeWebAuthn.

export function installWebAuthn(
  credentials: { create?: Mock; get?: Mock } = {},
  statics: Record<string, unknown> = {},
): { create: Mock; get: Mock } {
  vi.stubGlobal(
    "PublicKeyCredential",
    Object.assign(function PublicKeyCredential() {}, {
      parseCreationOptionsFromJSON: (o: unknown) => o,
      parseRequestOptionsFromJSON: (o: unknown) => o,
      ...statics,
    }),
  );
  const container = {
    create: credentials.create ?? vi.fn(),
    get: credentials.get ?? vi.fn(),
  };
  vi.stubGlobal("navigator", { credentials: container });
  return container;
}

export function removeWebAuthn() {
  vi.unstubAllGlobals();
}

/** What a browser throws when the person dismisses its prompt. */
export const dismissed = () =>
  new DOMException("The operation was not allowed.", "NotAllowedError");

/** A credential as navigator.credentials returns it. */
export const credentialOf = (json: unknown) => ({ toJSON: () => json });

const K = Uint32Array.from(
  "428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da 983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2"
    .split(" ")
    .map((h) => parseInt(h, 16)),
);

/** Synchronous SHA-256, so the fake's `prfFor` can answer without awaiting. */
function sha256(data: Uint8Array): Uint8Array {
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((data.length * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0);
  const h = Uint32Array.from([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((v, i) => (h[i] = (h[i] + v) | 0));
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((v, i) => outView.setUint32(i * 4, v));
  return out;
}

/** Synchronous HMAC-SHA-256 (RFC 2104). */
export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);
  const pad = (x: number) => block.map((b) => b ^ x);
  const inner = new Uint8Array(64 + data.length);
  inner.set(pad(0x36));
  inner.set(data, 64);
  const outer = new Uint8Array(96);
  outer.set(pad(0x5c));
  outer.set(sha256(inner), 64);
  return sha256(outer);
}

const asBytes = (v: unknown): Uint8Array | null => {
  if (typeof v === "string") return new Uint8Array(decodeBase64url(v));
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) {
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  }
  return null;
};

/** The PRF input the options ask for, as bytes (JSON or parsed form). */
function requestedInput(publicKey: unknown, id?: string): Uint8Array | null {
  const prf = (
    publicKey as {
      extensions?: {
        prf?: {
          eval?: { first?: unknown };
          evalByCredential?: Record<string, { first?: unknown }>;
        };
      };
    }
  )?.extensions?.prf;
  const first = (id && prf?.evalByCredential?.[id]?.first) ?? prf?.eval?.first;
  return asBytes(first);
}

/**
 * A deterministic fake authenticator. Its PRF output is
 * HMAC-SHA-256(secret, input) for a per-credential secret; `create` honours
 * `extensions.prf.eval` only when `prf` is true; `get` returns the same
 * output for the same input. `prf` defaults to true. Install `credentials` with `installWebAuthn`.
 */
export function fakePasskey(opts: { prf?: boolean } = {}): {
  credentials: { create: Mock; get: Mock };
  credentialId: string;
  prfFor(input: Uint8Array): Uint8Array;
} {
  const prfOn = opts.prf ?? true;
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const rawId = crypto.getRandomValues(new Uint8Array(16));
  const credentialId = encodeBase64url(rawId);
  const prfFor = (input: Uint8Array) => hmacSha256(secret, input);

  const credential = (extensions: Record<string, unknown>, kind: "create" | "get") => {
    const live = () => structuredClone(extensions);
    const toJSON = () => {
      const results = live() as { prf?: { results?: { first?: unknown } } };
      const first = results.prf?.results?.first;
      if (first instanceof ArrayBuffer) {
        results.prf!.results!.first = encodeBase64url(first);
      }
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response:
          kind === "create"
            ? { clientDataJSON: "Y2Q", attestationObject: "YW8" }
            : { clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" },
        clientExtensionResults: results,
      };
    };
    return { id: credentialId, toJSON, getClientExtensionResults: live };
  };

  const create = vi.fn(async (req: { publicKey?: unknown }) => {
    const input = requestedInput(req.publicKey);
    const prf: Record<string, unknown> = { enabled: prfOn };
    if (prfOn && input) {
      prf.results = { first: prfFor(input).slice().buffer };
    }
    return credential(prfOn ? { prf } : {}, "create");
  });
  const get = vi.fn(async (req: { publicKey?: unknown }) => {
    const input = requestedInput(req.publicKey, credentialId);
    const extensions =
      prfOn && input ? { prf: { results: { first: prfFor(input).slice().buffer } } } : {};
    return credential(extensions, "get");
  });
  return { credentials: { create, get }, credentialId, prfFor };
}
