// Device labels (index 4.3): AES-256-GCM under the DEK, so the server never reads them.
import { b64u, nulJoined, randomBytes, u32be, unb64uMax, utf8, type Bytes } from "./bytes";

/** Wire shape of index 4.3; binary fields are base64url. */
export interface Label {
  kid: string;
  kgen: number;
  n: string;
  ct: string;
}

/** The server caps a label's `ct` at 256 bytes; AES-GCM adds a 16-byte tag. */
export const LABEL_MAX_BYTES = 240;

/** User-facing copy: it moves into SYNC_MSG once src/sync/messages.ts exists. */
export const UNKNOWN_DEVICE = "Unknown device";

function utf8Length(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  return codePoint < 0x10000 ? 3 : 4; // a lone surrogate encodes as U+FFFD: 3 bytes
}

/** Trims, then cuts at a code point boundary so the UTF-8 size is at most 240 bytes. */
export function clampLabel(text: string): string {
  let out = "";
  let bytes = 0;
  for (const ch of text.trim()) {
    bytes += utf8Length(ch.codePointAt(0)!);
    if (bytes > LABEL_MAX_BYTES) break;
    out += ch;
  }
  return out;
}

function labelAad(accountId: string, kid: string, kgen: number): Bytes {
  return nulJoined("prune/v1/label", accountId, kid, u32be(kgen));
}

export async function sealLabel(
  label: string,
  dek: CryptoKey,
  accountId: string,
  kid: string,
  kgen: number,
): Promise<Label> {
  const n = randomBytes(12);
  const params = { name: "AES-GCM", iv: n, additionalData: labelAad(accountId, kid, kgen) };
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, dek, utf8(clampLabel(label))));
  return { kid, kgen, n: b64u(n), ct: b64u(ct) };
}

/**
 * A label under keys other than the current ones, or one that fails to open, is
 * "Unknown device": labels are cosmetic, so they never fail the device list.
 */
export async function openLabel(
  l: Label,
  dek: CryptoKey,
  accountId: string,
  current: { kid: string; kgen: number },
): Promise<string> {
  if (l.kid !== current.kid || l.kgen !== current.kgen) return UNKNOWN_DEVICE;
  try {
    const n = unb64uMax(l.n, 12);
    if (n.length !== 12) return UNKNOWN_DEVICE;
    const params = { name: "AES-GCM", iv: n, additionalData: labelAad(accountId, l.kid, l.kgen) };
    const plain = await crypto.subtle.decrypt(params, dek, unb64uMax(l.ct, LABEL_MAX_BYTES + 16));
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    return UNKNOWN_DEVICE;
  }
}
