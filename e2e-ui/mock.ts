// An in-page stand-in for the sync API, for the dialog's browser tests: it stores what is
// PUT, answers ETag and 304 like spec 6 and can fail on demand. It does not verify
// signatures or the ALTCHA proof (the end-to-end suite against the real API does).
import { readFileSync } from "node:fs";
import type { BrowserContext, Route } from "@playwright/test";

export const API = "http://127.0.0.1:18081";
const challenge = JSON.parse(readFileSync("src/sync/altcha/fixture.json", "utf8")).challenge;

interface Env {
  ver: number;
  n: string;
  ct: string;
}

export class MockApi {
  boards = new Map<string, Env>();
  puts: { id: string; baseVer: number }[] = [];
  /** Answer the next PUT with this status (`full` for 507, `unauthorized` for 401). */
  failNextPut: { status: number; code: string } | null = null;
  delayPutMs = 0;
  /** PUTs that reached the mock (a delayed one counts at once). */
  putsArrived = 0;
  /** GETs of the board that reached the mock. */
  getsArrived = 0;

  async install(context: BrowserContext): Promise<void> {
    await context.route(`${API}/**`, (route) => this.handle(route));
  }

  drop(id: string): void {
    this.boards.delete(id);
  }

  private reply(route: Route, status: number, body?: unknown, extra: Record<string, string> = {}) {
    return route.fulfill({
      status,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "authorization, content-type, if-none-match",
        "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",
        "access-control-expose-headers": "etag, date, retry-after",
        date: new Date().toUTCString(),
        "content-type": "application/json",
        ...extra,
      },
      body: body === undefined ? "" : JSON.stringify(body),
    });
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return void (await this.reply(route, 204));
    if (path.endsWith("/altcha/challenge")) return void (await this.reply(route, 200, challenge));
    const id = /id=([0-9A-Z]{26})/.exec(req.headers()["authorization"] ?? "")?.[1];
    if (!path.endsWith("/board") || !id) return void (await this.reply(route, 404, {}));
    const row = this.boards.get(id);
    const tag = (e: Env) => `"${e.ver}.${e.n}"`;
    if (req.method() === "GET") {
      this.getsArrived++;
      if (!row) return void (await this.reply(route, 404, { code: "not_found", message: "gone" }));
      if (req.headers()["if-none-match"] === tag(row)) {
        return void (await this.reply(route, 304, undefined, { etag: tag(row) }));
      }
      return void (await this.reply(route, 200, row, { etag: tag(row) }));
    }
    if (req.method() === "DELETE") {
      if (!row) return void (await this.reply(route, 404, { code: "not_found", message: "gone" }));
      this.boards.delete(id);
      return void (await this.reply(route, 204));
    }
    const body = JSON.parse(req.postData() ?? "{}") as { baseVer: number; envelope: Env };
    this.putsArrived++;
    if (this.delayPutMs) await new Promise((r) => setTimeout(r, this.delayPutMs));
    if (this.failNextPut) {
      const f = this.failNextPut;
      this.failNextPut = null;
      return void (await this.reply(route, f.status, { code: f.code, message: f.code }));
    }
    this.puts.push({ id, baseVer: body.baseVer });
    if (row && row.ver !== body.baseVer) {
      return void (await this.reply(route, 409, { code: "conflict", message: "x", board: row }));
    }
    if (!row && body.baseVer !== 0) {
      return void (await this.reply(route, 404, { code: "not_found", message: "gone" }));
    }
    this.boards.set(id, body.envelope);
    return void (await this.reply(route, row ? 200 : 201, { ver: body.envelope.ver }));
  }
}
