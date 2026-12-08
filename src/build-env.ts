export type BuildCommand = "dev" | "build" | "preview" | "sync";

const DEV_SITE_URL = "http://localhost:4321";
const ERR_REQUIRED = "SITE_URL is required for a build.";
const ERR_API_SHAPE =
  "PUBLIC_API_URL must be https://<host>, or http://localhost or http://127.0.0.1 with any port.";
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
  const origin = parseOrigin(raw);
  return origin ? { siteUrl: origin, errors: [] } : { siteUrl: DEV_SITE_URL, errors: [ERR_SHAPE] };
}

export function readPublicEnv(
  env: Record<string, string | undefined>,
  // Same signature as readSiteUrl's command; the API origin is optional in every mode.
  _command: BuildCommand,
): { apiUrl: string | null; errors: string[] } {
  const raw = env.PUBLIC_API_URL;
  if (!raw) return { apiUrl: null, errors: [] };
  const origin = parseOrigin(raw);
  return origin ? { apiUrl: origin, errors: [] } : { apiUrl: null, errors: [ERR_API_SHAPE] };
}

export function connectSrc(apiUrl: string | null): string {
  return apiUrl ? `connect-src 'self' ${apiUrl}` : "connect-src 'self'";
}
