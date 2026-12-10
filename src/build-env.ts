export type BuildCommand = "dev" | "build" | "preview" | "sync";

const DEV_SITE_URL = "http://localhost:4321";
const ERR_REQUIRED = "SITE_URL is required for a build.";
const ERR_API_SHAPE =
  "PUBLIC_API_URL must be https://<host>, same-origin, or http://localhost or http://127.0.0.1 with any port.";
const ERR_SHAPE =
  "SITE_URL must be https://<host>, or http://localhost or http://127.0.0.1 with any port.";

// The origin lands in the CSP and in the CSP-safe `connect-src` list, so only a plain
// host (letters, digits, dots, hyphens) with an optional port is accepted.
function parseOrigin(raw: string): string | null {
  if (/[?#;*%\s]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) return null;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  if (!/^[a-z0-9.-]+$/.test(url.hostname)) return null;
  return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ""}`;
}

export function readSiteUrl(
  raw: string | undefined,
  command: BuildCommand,
): { siteUrl: string; errors: string[] } {
  if (!raw) {
    return command === "build"
      ? { siteUrl: DEV_SITE_URL, errors: [ERR_REQUIRED] }
      : { siteUrl: DEV_SITE_URL, errors: [] };
  }
  const origin = parseOrigin(raw.trim());
  return origin ? { siteUrl: origin, errors: [] } : { siteUrl: DEV_SITE_URL, errors: [ERR_SHAPE] };
}

export type ApiTarget =
  | { mode: "off" }
  | { mode: "same-origin" }
  | { mode: "origin"; origin: string };

const OFF: ApiTarget = { mode: "off" };

export function readPublicEnv(env: Record<string, string | undefined>): {
  api: ApiTarget;
  errors: string[];
} {
  const raw = env.PUBLIC_API_URL?.trim();
  if (!raw) return { api: OFF, errors: [] };
  if (raw === "same-origin") return { api: { mode: "same-origin" }, errors: [] };
  const origin = parseOrigin(raw);
  return origin
    ? { api: { mode: "origin", origin }, errors: [] }
    : { api: OFF, errors: [ERR_API_SHAPE] };
}

export function connectSrc(api: ApiTarget): string {
  return api.mode === "origin" ? `connect-src 'self' ${api.origin}` : "connect-src 'self'";
}

/** null: sync off; "": same origin (relative URLs); otherwise the origin. */
export function apiBase(api: ApiTarget): string | null {
  return api.mode === "off" ? null : api.mode === "same-origin" ? "" : api.origin;
}

export interface Operator {
  name: string;
  email: string;
  details: string;
}

const OPERATOR_VARS = [
  ["name", "PUBLIC_OPERATOR_NAME"],
  ["email", "PUBLIC_CONTACT_EMAIL"],
  ["details", "PUBLIC_OPERATOR_DETAILS"],
] as const;

/**
 * Who runs this copy of prune, printed on the privacy and terms pages. All three variables or
 * none: a partial set is an error, so a page never names half an operator.
 */
export function readOperatorEnv(env: Record<string, string | undefined>): {
  operator: Operator | null;
  errors: string[];
} {
  const values = OPERATOR_VARS.map(([, name]) => env[name]?.trim() ?? "");
  if (values.every((v) => v === "")) return { operator: null, errors: [] };
  const missing = OPERATOR_VARS.filter((_, i) => values[i] === "").map(([, name]) => name);
  if (missing.length > 0) {
    return {
      operator: null,
      errors: [
        `Set all three of ${OPERATOR_VARS.map(([, n]) => n).join(", ")} or none: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing.`,
      ],
    };
  }
  const [name, email, details] = values as [string, string, string];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { operator: null, errors: ["PUBLIC_CONTACT_EMAIL must be an email address."] };
  }
  return { operator: { name, email, details }, errors: [] };
}
