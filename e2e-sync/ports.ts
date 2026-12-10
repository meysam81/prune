// The two ports of a run (scripts/e2e-sync.sh sets them, with these defaults).
export const API_PORT = Number(process.env.E2E_SYNC_API_PORT ?? 18080);
export const SITE_PORT = Number(process.env.E2E_SYNC_SITE_PORT ?? 14322);
export const API = `http://127.0.0.1:${API_PORT}`;
export const SITE = `http://localhost:${SITE_PORT}`;
