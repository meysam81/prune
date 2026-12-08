import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("./wait-api.sh", import.meta.url));

// The script takes only an https origin (the web-deploy guard's rule) and the
// fake server speaks plain HTTP, so a curl shim first on PATH turns
// https:// into http:// before the real curl runs.
const shimDir = mkdtempSync(join(tmpdir(), "wait-api-curl-"));
const realCurl = execFileSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
writeFileSync(
  join(shimDir, "curl"),
  `#!/usr/bin/env bash\nexec ${JSON.stringify(realCurl)} "\${@/#https:\\/\\//http://}"\n`,
  { mode: 0o755 },
);
afterAll(() => rmSync(shimDir, { recursive: true, force: true }));

type Reply = { status: number; body: string };

const servers: Server[] = [];

// The fake server lives in this process, so the script must run async:
// a blocking spawnSync would stop the server from answering. `paths` records
// every request, so a test can prove the script never polled.
function serve(
  replies: Reply[],
  port = 0,
): Promise<{ server: Server; port: number; paths: string[] }> {
  let n = 0;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    const r = replies[Math.min(n++, replies.length - 1)];
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(r.body);
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () =>
      resolve({ server, port: (server.address() as AddressInfo).port, paths }),
    );
  });
}

const ver = (v: string): Reply => ({ status: 200, body: JSON.stringify({ version: v }) });

function run(env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [script], {
      env: {
        ...process.env,
        PATH: `${shimDir}:${process.env.PATH}`,
        INTERVAL_SECONDS: "0.1",
        TIMEOUT_SECONDS: "20",
        ...env,
      },
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

test("exits 0 at once when the version already matches", async () => {
  const { port, paths } = await serve([ver("0.1.0")]);
  const r = await run({ API_URL: `https://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  expect(r.code).toBe(0);
  expect(paths).toEqual(["/api/v1/version"]);
});

test("keeps polling past an older version", async () => {
  const { port } = await serve([ver("0.0.9"), ver("0.0.9"), ver("0.1.0")]);
  const r = await run({ API_URL: `https://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  expect(r.code).toBe(0);
});

test("keeps polling through 404s and invalid JSON", async () => {
  const { port } = await serve([
    { status: 404, body: "{}" },
    { status: 200, body: "<html>" },
    { status: 404, body: "{}" },
    ver("0.1.0"),
  ]);
  const r = await run({ API_URL: `https://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  expect(r.code).toBe(0);
});

test("keeps polling while the connection is refused", async () => {
  const { server, port } = await serve([ver("0.1.0")]);
  await new Promise((r) => server.close(r));
  const running = run({ API_URL: `https://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  await new Promise((r) => setTimeout(r, 600));
  await serve([ver("0.1.0")], port);
  expect((await running).code).toBe(0);
});

test("times out with 1 and names the last version seen, a newer one included", async () => {
  const { port } = await serve([ver("0.2.0")]);
  const r = await run({
    API_URL: `https://127.0.0.1:${port}`,
    WANT_TAG: "v0.1.0",
    TIMEOUT_SECONDS: "1",
  });
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("0.2.0");
});

test("accepts a WANT_TAG without the leading v", async () => {
  const { port } = await serve([ver("0.1.0")]);
  const r = await run({ API_URL: `https://127.0.0.1:${port}`, WANT_TAG: "0.1.0" });
  expect(r.code).toBe(0);
});

test.each([
  { body: '{"version":""}', name: "an empty version" },
  { body: '{"version":null}', name: "a null version" },
])("keeps polling past $name until the timeout", async ({ body }) => {
  const { port, paths } = await serve([{ status: 200, body }]);
  const r = await run({
    API_URL: `https://127.0.0.1:${port}`,
    WANT_TAG: "v0.1.0",
    TIMEOUT_SECONDS: "1",
  });
  expect(r.code).toBe(1);
  expect(paths.length).toBeGreaterThan(1);
});

// A bad input fails in seconds with 2, before the first request, instead of
// polling for the whole timeout.
test.each(["v", "v1.2", "1.2.3.4", "latest"])(
  "refuses WANT_TAG %j with 2, without polling",
  async (tag) => {
    const { port, paths } = await serve([ver("")]);
    const r = await run({
      API_URL: `https://127.0.0.1:${port}`,
      WANT_TAG: tag,
      TIMEOUT_SECONDS: "2",
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("WANT_TAG");
    expect(paths).toEqual([]);
  },
);

test.each([
  { name: "plain http", url: (p: number) => `http://127.0.0.1:${p}` },
  { name: "a trailing slash", url: (p: number) => `https://127.0.0.1:${p}/` },
  { name: "a path", url: (p: number) => `https://127.0.0.1:${p}/api` },
  { name: "an uppercase host", url: (p: number) => `https://LOCALHOST:${p}` },
])("refuses an API_URL with $name with 2, without polling", async ({ url }) => {
  const { port, paths } = await serve([ver("0.1.0")]);
  const r = await run({ API_URL: url(port), WANT_TAG: "v0.1.0", TIMEOUT_SECONDS: "2" });
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("API_URL");
  expect(paths).toEqual([]);
});
