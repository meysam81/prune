import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { connect } from "node:net";

// A signer of the test's own for the calls the browser client cannot make: the server only checks
// signatures (spec 6.1), it never decrypts, so any key makes a board.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const b64u = (b: Buffer): string => b.toString("base64url");

function crockford(id: Buffer): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of id) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

/** A board key of the test's own: the server never decrypts, it only checks signatures. */
export function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    id: crockford(randomBytes(16)),
    priv: createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" })),
    pub: Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url"),
  };
}

type Key = ReturnType<typeof newKey>;

export function authorization(
  key: Key,
  method: string,
  body: Buffer,
  o: { withKey?: boolean; t?: string } = {},
) {
  const t = o.t ?? String(Math.floor(Date.now() / 1000));
  const d = createHash("sha256").update(body).digest();
  const msg = Buffer.concat([Buffer.from(`prune/v1/req\0${method}\0${key.id}\0${t}\0`), d]);
  const sig = sign(null, msg, key.priv);
  let h = `Prune-Sig id=${key.id}, t=${t}, d=${b64u(d)}, sig=${b64u(sig)}`;
  if (o.withKey) h += `, k=${b64u(key.pub)}`;
  return h;
}

/**
 * Holds both upload slots of one address (two signed PUT bodies that never finish arriving) and returns the
 * functions that free them. Each hold is a create attempt: it spends one of the address's five tokens.
 */
export async function holdUploadSlots(ip: string): Promise<Array<() => void>> {
  const hold = (): Promise<() => void> =>
    new Promise((resolve, reject) => {
      const body = Buffer.alloc(1000, 0x20);
      const s = connect(18080, "127.0.0.1");
      s.on("error", reject);
      s.on("connect", () => {
        s.write(
          [
            "PUT /api/v1/board HTTP/1.1",
            "Host: 127.0.0.1:18080",
            `X-Forwarded-For: ${ip}`,
            "Content-Type: application/json",
            `Content-Length: ${body.length}`,
            `Authorization: ${authorization(newKey(), "PUT", body, { withKey: true })}`,
            "",
            "",
          ].join("\r\n"),
        );
        s.write(body.subarray(0, 10)); // the rest never comes: the slot stays taken
        setTimeout(() => resolve(() => s.destroy()), 400);
      });
    });
  return [await hold(), await hold()];
}
