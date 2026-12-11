import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { readFileSync } from "node:fs";
import process from "node:process";
import { createRequest } from "../../src/lib/api";
import { loadConfig } from "./config";
import { brokenDevice, createDevice } from "./device";
import { SAY } from "./messages";
import { INSTRUCTIONS, registerTools } from "./tools";

declare const __PRUNE_MCP_VERSION__: string;

// stdout is the protocol: every line of ours goes to stderr.
const log = (line: string): void => void process.stderr.write(`prune-mcp: ${line}\n`);
const quiet = {
  debug() {},
  info() {},
  warn: () => log("sdk warning"),
  error: () => log("sdk error"),
};

const cfg = await loadConfig(process.env, {
  readFile: (path) => readFileSync(path, "utf8"),
  nodeVersion: process.versions.node,
});
log(
  `${__PRUNE_MCP_VERSION__}; api ${cfg.ok ? cfg.base : "not configured"}; ${cfg.readOnly ? "read-only" : "read and write"}`,
);
if (!cfg.ok) log(SAY[cfg.code]);

const device = cfg.ok
  ? createDevice({ secret: cfg.secret, request: createRequest(cfg.base), log })
  : brokenDevice(cfg.code);

// The answers being worked out, across every server instance `serveStdio` makes.
const answering = new Set<Promise<unknown>>();

const handle = serveStdio(
  () => {
    const server = new McpServer(
      { name: "prune", version: __PRUNE_MCP_VERSION__ },
      {
        instructions: INSTRUCTIONS,
        capabilities: { tools: { listChanged: false } },
        logger: quiet,
      },
    );
    registerTools(server, device, { readOnly: cfg.readOnly, log, answering });
    return server;
  },
  { onerror: (err) => log(`protocol error: ${err.name}`) },
);

// A last push of a held write may take a few seconds; a call stuck on the network must not
// keep the process alive after the client has gone.
const SHUTDOWN_MS = 10_000;
let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  const deadline = new Promise<void>((done) => setTimeout(done, SHUTDOWN_MS));
  // The device first (it waits for the call in flight), then that call's answer, then one
  // turn of the event loop so the SDK writes it, then the transport. Last, an empty write: its
  // callback runs once everything queued on stdout before it has left the process (a pipe the
  // client is slow to read holds the rest back, and exit would drop it).
  const closed = device
    .close()
    .then(() => Promise.allSettled(answering))
    .then(() => new Promise<void>((done) => setTimeout(done, 0)))
    .then(() => handle.close())
    .then(() => new Promise<void>((done) => process.stdout.write("", () => done())))
    .catch(() => log("shutdown threw"));
  await Promise.race([closed, deadline]);
  process.exit(0);
}
process.stdin.once("end", () => void shutdown());
process.stdin.once("close", () => void shutdown());
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
