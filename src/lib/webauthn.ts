// ponytail: copied from the owner's other app; extract into a shared package when a third
// app needs it (spec 9.5).
// WebAuthn in the browser, with no dependency: feature detection, the two
// ceremonies, and the base64url codec they fall back to where the browser has
// no JSON helpers (PublicKeyCredential.parse*OptionsFromJSON, toJSON). The
// options arrive as the server wrote them (binary fields in base64url) and the
// credential goes back as toJSON() writes it; the only changes are the PRF input added to the options
// and the PRF output kept out of the credential's JSON. A
// dismissed or aborted prompt is not a failure: the ceremonies answer null and
// the caller says so calmly, without telling the server anything.

/** A ceremony the server began: its flow, the options, how to mediate. */
export interface Begun {
  flowId: string;
  options: unknown;
  mediation: "" | "conditional";
}

/** What this browser can do with passkeys. */
export interface Capabilities {
  webauthn: boolean;
  conditionalGet: boolean;
  conditionalCreate: boolean;
  signal: boolean;
}

/**
 * The browser's credential: its JSON form for the server, already stripped of
 * any PRF output and HMAC secrets, and the PRF result read from the live
 * credential (the JSON form may have lost it).
 */
export interface Credential2 {
  json: unknown;
  prf: Uint8Array | null;
  prfEnabled: boolean;
}

/** A finished ceremony: the flow it ran on and the browser's credential. */
export interface Ran {
  begun: Begun;
  credential: Credential2;
}

type Json = Record<string, unknown>;

/** The wire's `{flowId, options}`; the caller sets the mediation. */
export function toBegun(wire: { flowId: string; options: unknown }): Begun {
  return { flowId: wire.flowId, options: wire.options, mediation: "" };
}

function pkc(): typeof PublicKeyCredential | undefined {
  return (globalThis as { PublicKeyCredential?: typeof PublicKeyCredential }).PublicKeyCredential;
}

/** Whether this browser can run a ceremony at all. */
export function isSupported(): boolean {
  const container = typeof navigator === "undefined" ? undefined : navigator.credentials;
  return (
    pkc() !== undefined &&
    typeof container?.create === "function" &&
    typeof container?.get === "function"
  );
}

/**
 * The browser's capabilities, from getClientCapabilities where it exists and
 * from the older probes otherwise. Never throws.
 */
export async function capabilities(): Promise<Capabilities> {
  const PKC = pkc();
  if (!PKC || !isSupported()) {
    return {
      webauthn: false,
      conditionalGet: false,
      conditionalCreate: false,
      signal: false,
    };
  }
  if (typeof PKC.getClientCapabilities === "function") {
    try {
      const caps = await PKC.getClientCapabilities();
      return {
        webauthn: true,
        conditionalGet: caps.conditionalGet === true,
        conditionalCreate: caps.conditionalCreate === true,
        signal: caps.signalAllAcceptedCredentials === true,
      };
    } catch {
      // Fall back to the older probes below.
    }
  }
  let conditionalGet = false;
  if (typeof PKC.isConditionalMediationAvailable === "function") {
    try {
      conditionalGet = (await PKC.isConditionalMediationAvailable()) === true;
    } catch {
      conditionalGet = false;
    }
  }
  return {
    webauthn: true,
    conditionalGet,
    conditionalCreate: false,
    signal: typeof PKC.signalAllAcceptedCredentials === "function",
  };
}

/** The person dismissed the prompt, or it was aborted: nothing happened. */
export function isCancelled(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return name === "NotAllowedError" || name === "AbortError";
}

/**
 * Tells the browser's passkey manager the person's current name, so its saved
 * entry follows a rename. Only with an RP ID and a user handle the server
 * actually holds; does nothing where the Signal API is missing, and never
 * throws.
 */
export function signalCurrentUserDetails(
  rpId: string,
  userId: string | null,
  name: string,
  displayName: string,
): void {
  const PKC = pkc();
  if (!rpId || !userId) return;
  if (typeof PKC?.signalCurrentUserDetails !== "function") return;
  try {
    PKC.signalCurrentUserDetails({
      rpId,
      userId,
      name,
      displayName,
    }).catch(() => {});
  } catch {
    // An implementation that throws instead of rejecting: nothing to do.
  }
}

/** The authenticator already holds a credential the options excluded. */
export function isAlreadyRegistered(err: unknown): boolean {
  return (err as { name?: unknown } | null | undefined)?.name === "InvalidStateError";
}

export function encodeBase64url(data: ArrayBuffer | ArrayBufferView): string {
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Reads base64url (or standard base64, padded or not). */
export function decodeBase64url(text: string): ArrayBuffer {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out.buffer;
}

const bytesOf = (v: unknown) => (typeof v === "string" ? decodeBase64url(v) : v);

const withIds = (list: unknown) =>
  Array.isArray(list) ? list.map((d: Json) => ({ ...d, id: bytesOf(d.id) })) : list;

/** The PRF inputs as bytes: the fallback's stand-in for the JSON parser. */
function withPrfBytes(extensions: unknown): unknown {
  const prf = (extensions as { prf?: Json } | undefined)?.prf;
  if (!prf || typeof prf !== "object") return extensions;
  const pair = (v: unknown) => {
    if (!v || typeof v !== "object") return v;
    const { first, second } = v as Json;
    const out: Json = { ...(v as Json) };
    if (first !== undefined) out.first = bytesOf(first);
    if (second !== undefined) out.second = bytesOf(second);
    return out;
  };
  const out: Json = { ...prf };
  if (prf.eval !== undefined) out.eval = pair(prf.eval);
  const byCred = prf.evalByCredential;
  if (byCred && typeof byCred === "object") {
    out.evalByCredential = Object.fromEntries(
      Object.entries(byCred as Json).map(([id, v]) => [id, pair(v)]),
    );
  }
  return { ...(extensions as Json), prf: out };
}

/**
 * A copy of the options asking the authenticator to evaluate its PRF at
 * `input`, merged into any extensions the server already named.
 */
export function withPrfInput(options: unknown, input: Uint8Array): unknown {
  const json = (options ?? {}) as Json;
  return {
    ...json,
    extensions: {
      ...((json.extensions ?? {}) as Json),
      prf: { eval: { first: encodeBase64url(input) } },
    },
  };
}

function creationOptions(json: Json): PublicKeyCredentialCreationOptions {
  const PKC = pkc();
  if (typeof PKC?.parseCreationOptionsFromJSON === "function") {
    return PKC.parseCreationOptionsFromJSON(
      json as unknown as PublicKeyCredentialCreationOptionsJSON,
    );
  }
  const user = (json.user ?? {}) as Json;
  const out: Json = {
    ...json,
    challenge: bytesOf(json.challenge),
    user: { ...user, id: bytesOf(user.id) },
  };
  if (json.excludeCredentials !== undefined) {
    out.excludeCredentials = withIds(json.excludeCredentials);
  }
  if (json.extensions !== undefined) {
    out.extensions = withPrfBytes(json.extensions);
  }
  return out as unknown as PublicKeyCredentialCreationOptions;
}

function requestOptions(json: Json): PublicKeyCredentialRequestOptions {
  const PKC = pkc();
  if (typeof PKC?.parseRequestOptionsFromJSON === "function") {
    return PKC.parseRequestOptionsFromJSON(
      json as unknown as PublicKeyCredentialRequestOptionsJSON,
    );
  }
  const out: Json = { ...json, challenge: bytesOf(json.challenge) };
  if (json.allowCredentials !== undefined) {
    out.allowCredentials = withIds(json.allowCredentials);
  }
  if (json.extensions !== undefined) {
    out.extensions = withPrfBytes(json.extensions);
  }
  return out as unknown as PublicKeyCredentialRequestOptions;
}

/** The credential as toJSON() writes it, built by hand where it is missing. */
function credentialJSON(cred: PublicKeyCredential): unknown {
  if (typeof cred.toJSON === "function") {
    try {
      return cred.toJSON();
    } catch {
      // Some password-manager shims break toJSON: encode it below.
    }
  }
  const r = cred.response as Partial<
    AuthenticatorAttestationResponse & AuthenticatorAssertionResponse
  >;
  const response: Json = { clientDataJSON: encodeBase64url(r.clientDataJSON as ArrayBuffer) };
  if (r.attestationObject) {
    response.attestationObject = encodeBase64url(r.attestationObject);
    response.transports = typeof r.getTransports === "function" ? r.getTransports() : [];
  } else {
    response.authenticatorData = encodeBase64url(r.authenticatorData as ArrayBuffer);
    response.signature = encodeBase64url(r.signature as ArrayBuffer);
    if (r.userHandle) response.userHandle = encodeBase64url(r.userHandle);
  }
  const out: Json = {
    id: cred.id,
    rawId: encodeBase64url(cred.rawId),
    type: cred.type,
    response,
    clientExtensionResults:
      typeof cred.getClientExtensionResults === "function" ? cred.getClientExtensionResults() : {},
  };
  if (cred.authenticatorAttachment) {
    out.authenticatorAttachment = cred.authenticatorAttachment;
  }
  return out;
}

/**
 * The PRF result of the live credential, read before conversion: toJSON()
 * carries it as base64url and a shim may drop it.
 */
function readPrf(cred: PublicKeyCredential): {
  prf: Uint8Array | null;
  prfEnabled: boolean;
} {
  let prf: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } } | undefined;
  try {
    prf = (cred.getClientExtensionResults?.() as { prf?: typeof prf } | undefined)?.prf;
  } catch {
    prf = undefined;
  }
  const first = prf?.results?.first;
  let bytes: Uint8Array | null = null;
  if (Object.prototype.toString.call(first) === "[object ArrayBuffer]") {
    bytes = new Uint8Array((first as ArrayBuffer).slice(0));
  } else if (ArrayBuffer.isView(first)) {
    bytes = new Uint8Array(
      first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength),
    );
  }
  return { prf: bytes, prfEnabled: prf?.enabled === true || bytes !== null };
}

/**
 * A copy of the credential's JSON without the PRF output (and the HMAC secret
 * members): the server refuses a response that carries them.
 */
export function stripPrf(json: unknown): unknown {
  const results = (json as { clientExtensionResults?: unknown } | null)?.clientExtensionResults;
  if (!results || typeof results !== "object") return json;
  const rest: Json = { ...(results as Json) };
  delete rest.prf;
  delete rest.hmacCreateSecret;
  delete rest.hmacGetSecret;
  return { ...(json as Json), clientExtensionResults: rest };
}

/**
 * Tells the browser's passkey manager a credential no longer exists. Only
 * after the person deleted the account; does nothing where the Signal API is
 * missing, and never throws.
 */
export function signalUnknownCredential(rpId: string, credentialId: string): void {
  const PKC = pkc() as
    | {
        signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>;
      }
    | undefined;
  if (typeof PKC?.signalUnknownCredential !== "function") return;
  try {
    PKC.signalUnknownCredential({ rpId, credentialId }).catch(() => {});
  } catch {
    // An implementation that throws instead of rejecting: nothing to do.
  }
}

async function settle(pending: Promise<Credential | null>): Promise<Credential2 | null> {
  try {
    const cred = await pending;
    if (!cred) return null;
    const live = cred as PublicKeyCredential;
    const { prf, prfEnabled } = readPrf(live);
    return { json: stripPrf(credentialJSON(live)), prf, prfEnabled };
  } catch (err) {
    if (isCancelled(err)) return null;
    throw err;
  }
}

// The one ceremony started without the person (the automatic passkey
// upgrade's create) gives way to any ceremony they start: a browser runs one
// at a time, and their prompt wins.
let background: AbortController | null = null;

/**
 * navigator.credentials.create() in the background, always with mediation
 * "conditional" (never a prompt). Any modal ceremony, or abortBackground(),
 * ends it; null when the browser declined or it was ended.
 */
export async function createInBackground(b: Begun): Promise<Credential2 | null> {
  abortBackground();
  const own = new AbortController();
  background = own;
  try {
    return await createCredential({ ...b, mediation: "conditional" }, own.signal);
  } finally {
    if (background === own) background = null;
  }
}

/** Ends the background ceremony, if one is pending. */
export function abortBackground(): void {
  background?.abort();
  background = null;
}

/**
 * navigator.credentials.create(); null when the prompt was dismissed. A modal
 * create ends the background one first.
 */
export function createCredential(b: Begun, signal?: AbortSignal): Promise<Credential2 | null> {
  const request: CredentialCreationOptions & {
    mediation?: CredentialMediationRequirement;
  } = { publicKey: creationOptions(b.options as Json) };
  if (b.mediation === "conditional") request.mediation = "conditional";
  else abortBackground();
  if (signal) request.signal = signal;
  return settle(navigator.credentials.create(request));
}

/**
 * navigator.credentials.get(); null when the prompt was dismissed. A modal
 * get ends the background ceremony first.
 */
export function getCredential(b: Begun, signal?: AbortSignal): Promise<Credential2 | null> {
  const request: CredentialRequestOptions = {
    publicKey: requestOptions(b.options as Json),
  };
  if (b.mediation === "conditional") request.mediation = "conditional";
  else abortBackground();
  if (signal) request.signal = signal;
  return settle(navigator.credentials.get(request));
}

/** Kept options are dropped this long before the server's flow would expire. */
const KEEP_MARGIN_MS = 15_000;
/** The flow's life when the options name no timeout. */
const DEFAULT_TIMEOUT_MS = 60_000;

export interface Ceremony {
  /** Runs one ceremony; null when the prompt was dismissed. */
  run(begin: () => Promise<Begun>, signal?: AbortSignal): Promise<Ran | null>;
  /** Drops kept options, so the next run asks the server again. */
  forget(): void;
  /** When the kept options stop being usable; 0 when none are kept. */
  keptUntil(): number;
}

/**
 * A ceremony that keeps its options when the prompt is dismissed: the server
 * never saw the attempt, so the next try reuses them, in the same click,
 * instead of asking again. That spends no rate limit and needs no new step-up,
 * and a browser that allows one prompt per click still gets its prompt. Once a
 * credential comes back the server consumes the flow, so nothing is kept. An
 * abort means the attempt moved on and drops the options too, unless
 * `keepAborted`: the caller aborts only to make way for another prompt, and
 * the flow it leaves is as unused as a dismissed one.
 */
export function ceremony(
  kind: "create" | "get",
  { keepAborted = false }: { keepAborted?: boolean } = {},
): Ceremony {
  let kept: { begun: Begun; until: number } | null = null;
  return {
    async run(begin, signal) {
      let next = kept && Date.now() < kept.until ? kept : null;
      kept = null;
      if (!next) {
        const begun = await begin();
        next = { begun, until: usableUntil(begun) };
      }
      const credential =
        kind === "create"
          ? await createCredential(next.begun, signal)
          : await getCredential(next.begun, signal);
      if (credential === null) {
        if (keepAborted || !signal?.aborted) kept = next;
        return null;
      }
      return { begun: next.begun, credential };
    },
    forget() {
      kept = null;
    },
    keptUntil() {
      return kept && Date.now() < kept.until ? kept.until : 0;
    },
  };
}

/**
 * When options begun at `now` stop being usable: a margin before the server's
 * flow expires, so a credential made from them still reaches a live flow.
 */
export function usableUntil(b: Begun, now = Date.now()): number {
  return now + lifetime(b) - KEEP_MARGIN_MS;
}

function lifetime(b: Begun): number {
  const timeout = (b.options as { timeout?: unknown } | null)?.timeout;
  return typeof timeout === "number" && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS;
}
