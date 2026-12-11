import { SITE } from "../../shared/site";
import { readPublicEnv } from "../../src/build-env";
import type { Bytes } from "../../src/sync/crypto/bytes";
import { parseKit } from "../../src/sync/crypto/kit";
import type { Code } from "./messages";

export const DEFAULT_API = SITE.api;
const MIN_NODE = 22;

export type Config =
  | { ok: true; secret: Bytes; base: string; readOnly: boolean }
  | { ok: false; code: Code; readOnly: boolean };

export interface ConfigDeps {
  /** The file's text; throws when it cannot be read. */
  readFile(path: string): string;
  /** `process.versions.node`. */
  nodeVersion: string;
}

async function hasEd25519(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the four variables. Never throws: a fault is a code every tool then answers with.
 * `PRUNE_KIT` is deleted from `env` once read. `PRUNE_READ_ONLY` fails safe: any value but
 * empty, `0` or `false` (trimmed, any case) means read-only.
 */
export async function loadConfig(
  env: Record<string, string | undefined>,
  deps: ConfigDeps,
): Promise<Config> {
  const readOnly = !["", "0", "false"].includes((env.PRUNE_READ_ONLY ?? "").trim().toLowerCase());
  const kitText = env.PRUNE_KIT;
  delete env.PRUNE_KIT;
  const kitFile = env.PRUNE_KIT_FILE?.trim();
  const fail = (code: Code): Config => ({ ok: false, code, readOnly });

  if (!(Number.parseInt(deps.nodeVersion, 10) >= MIN_NODE) || !(await hasEd25519())) {
    return fail("runtime");
  }
  const { api, errors } = readPublicEnv({
    PUBLIC_API_URL: env.PRUNE_API_URL?.trim() || DEFAULT_API,
  });
  if (errors.length > 0 || api.mode !== "origin") return fail("badApi");

  if (kitText && kitFile) return fail("twoKits");
  let text = kitText;
  if (!text && kitFile) {
    try {
      text = deps.readFile(kitFile);
    } catch {
      return fail("kitFile");
    }
  }
  if (!text || text.trim() === "") return fail("noKit");
  const kit = await parseKit(text);
  if (!kit.ok) return fail("badKit");
  return { ok: true, secret: kit.secret, base: api.origin, readOnly };
}
