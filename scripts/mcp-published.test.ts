import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("./mcp-published.sh", import.meta.url));
const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

/** A registry that answers each request with the next status; the last one repeats. */
function registry(statuses: number[]): Promise<{ url: string; paths: string[] }> {
  let n = 0;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    res.writeHead(statuses[Math.min(n++, statuses.length - 1)]!).end("{}");
  });
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths }),
    ),
  );
}

// The fake registry lives in this process, so the script runs async.
function run(
  version: string,
  url: string,
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [script, version], {
      env: {
        PATH: process.env.PATH ?? "",
        MCP_REGISTRY_URL: url,
        TRIES: "3",
        INTERVAL_SECONDS: "0",
      },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("exit", (code) => resolve({ code, out: out.trim(), err: err.trim() }));
  });
}

test("a published version is printed, after asking for exactly that version", async () => {
  const r = await registry([200]);
  expect(await run("1.2.3", r.url)).toEqual({ code: 0, out: "1.2.3", err: "" });
  expect(r.paths).toEqual(["/@prune-day%2Fmcp/1.2.3"]);
});

test("a version the registry does not have prints nothing, after asking again", async () => {
  const r = await registry([404]);
  expect(await run("1.2.3", r.url)).toEqual({ code: 0, out: "", err: "" });
  expect(r.paths).toHaveLength(3);
  // Published a moment ago: a 404 at first, then there.
  const late = await registry([404, 200]);
  expect((await run("1.2.3", late.url)).out).toBe("1.2.3");
});

test("a registry that fails is asked again, then counts as not published", async () => {
  const flaky = await registry([503, 200]);
  expect((await run("1.2.3", flaky.url)).out).toBe("1.2.3");
  const down = await registry([503]);
  const res = await run("1.2.3", down.url);
  expect(res.code).toBe(0);
  expect(res.out).toBe("");
  expect(res.err).toContain("treating it as not published");
  expect(down.paths).toHaveLength(3);
});

test("a malformed version exits 2 before any request", async () => {
  const r = await registry([200]);
  for (const bad of ["v1.2.3", "latest", "1.2"]) expect((await run(bad, r.url)).code).toBe(2);
  expect(r.paths).toEqual([]);
});

test("a registry that cannot be reached counts as not published, with a warning", async () => {
  const res = await run("1.2.3", "http://127.0.0.1:1");
  expect(res.code).toBe(0);
  expect(res.out).toBe("");
  expect(res.err).toContain("answered 000");
  expect(res.err).toContain("treating it as not published");
});

// web-deploy.yml runs the script only when it is executable (-x): a lost bit would hide the
// agents page silently.
test("the script is executable", () => {
  expect(statSync(script).mode & 0o111).not.toBe(0);
});
