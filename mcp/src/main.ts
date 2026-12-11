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
    registerTools(server, device, { readOnly: cfg.readOnly, log });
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
  await Promise.race([device.close().then(() => handle.close()), deadline]);
  process.exit(0);
}
process.stdin.once("end", () => void shutdown());
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
