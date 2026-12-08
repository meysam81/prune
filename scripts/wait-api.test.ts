import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("./wait-api.sh", import.meta.url));

type Reply = { status: number; body: string };

const servers: Server[] = [];

// The fake server lives in this process, so the script must run async:
// a blocking spawnSync would stop the server from answering.
function serve(replies: Reply[], port = 0): Promise<{ server: Server; port: number }> {
  let n = 0;
  const server = createServer((req, res) => {
    expect(req.url).toBe("/api/v1/version");
    const r = replies[Math.min(n++, replies.length - 1)];
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(r.body);
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    );
  });
}

const ver = (v: string): Reply => ({ status: 200, body: JSON.stringify({ version: v }) });

function run(env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [script], {
      env: { ...process.env, INTERVAL_SECONDS: "0.1", TIMEOUT_SECONDS: "20", ...env },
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
  const { port } = await serve([ver("0.1.0")]);
  const r = await run({ API_URL: `http://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  expect(r.code).toBe(0);
});

test("keeps polling past an older version", async () => {
  const { port } = await serve([ver("0.0.9"), ver("0.0.9"), ver("0.1.0")]);
  const r = await run({ API_URL: `http://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  expect(r.code).toBe(0);
});

test("keeps polling through 404s and invalid JSON", async () => {
  const { port } = await serve([
    { status: 404, body: "{}" },
    { status: 200, body: "<html>" },
    { status: 404, body: "{}" },
    ver("0.1.0"),
  ]);
  const r = await run({ API_URL: `http://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  expect(r.code).toBe(0);
});

test("keeps polling while the connection is refused", async () => {
  const { server, port } = await serve([ver("0.1.0")]);
  await new Promise((r) => server.close(r));
  const running = run({ API_URL: `http://127.0.0.1:${port}`, WANT_TAG: "v0.1.0" });
  await new Promise((r) => setTimeout(r, 600));
  await serve([ver("0.1.0")], port);
  expect((await running).code).toBe(0);
});

test("times out with 1 and names the last version seen, a newer one included", async () => {
  const { port } = await serve([ver("0.2.0")]);
  const r = await run({
    API_URL: `http://127.0.0.1:${port}`,
    WANT_TAG: "v0.1.0",
    TIMEOUT_SECONDS: "1",
  });
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("0.2.0");
});

test("accepts a WANT_TAG without the leading v", async () => {
  const { port } = await serve([ver("0.1.0")]);
  const r = await run({ API_URL: `http://127.0.0.1:${port}`, WANT_TAG: "0.1.0" });
  expect(r.code).toBe(0);
});
