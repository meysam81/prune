// End-to-end test of prune-mcp: the built file, over stdio, against the real Go API.
// Run by scripts/e2e-mcp.sh (bun runs this file; the server under test runs under Node).
import { spawn, type ChildProcess } from "node:child_process";
import { parseBoardDoc } from "../src/board/lib/schema";
import { createRequest } from "../src/lib/api";
import type { AltchaJob } from "../src/sync/altcha/client";
import { solveAltcha, type AltchaChallenge } from "../src/sync/altcha/solve";
import { formatKit, newKitSecret } from "../src/sync/crypto/kit";
import { createEngine } from "../src/sync/engine/engine";
import { newDevice } from "../src/sync/engine/test-support";
import { createBoardTransport } from "../src/sync/engine/transport";

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const API_BIN = env("E2E_MCP_API_BIN");
const DIR = env("E2E_MCP_DIR");
const PORT = env("E2E_MCP_API_PORT");
const NODE = process.env.E2E_MCP_NODE ?? "node";
const BUNDLE = "mcp/dist/prune-mcp.js";
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
function check(ok: unknown, what: string): void {
  if (ok) console.log(`ok   ${what}`);
  else {
    failures++;
    console.error(`FAIL ${what}`);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- the API ---
function startApi(): ChildProcess {
  return spawn(API_BIN, ["server"], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: DIR,
      PRUNE_LISTEN: `127.0.0.1:${PORT}`,
      PRUNE_DB_PATH: `${DIR}/prune.db`,
      PRUNE_LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
}
async function apiUp(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/api/v1/version`)).ok) return;
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  throw new Error("the API did not start");
}
async function stop(p: ChildProcess): Promise<void> {
  if (p.exitCode !== null || p.signalCode !== null) return;
  const gone = new Promise((r) => p.once("exit", r));
  p.kill("SIGTERM");
  await gone;
}

// --- the server under test, spoken to in JSON-RPC lines ---
function startMcp(extra: Record<string, string>) {
  const child = spawn(NODE, [BUNDLE], {
    env: { PATH: process.env.PATH ?? "", PRUNE_API_URL: BASE, ...extra },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  let nextId = 0;
  const waiting = new Map<number, (m: any) => void>();
  child.stdout!.on("data", (chunk) => {
    out += chunk;
    for (let i = out.indexOf("\n"); i >= 0; i = out.indexOf("\n")) {
      const line = out.slice(0, i).trim();
      out = out.slice(i + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
  });
  child.stderr!.on("data", (chunk) => (err += chunk));
  const send = (m: object) => child.stdin!.write(`${JSON.stringify(m)}\n`);
  const rpc = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 30_000);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      send({ jsonrpc: "2.0", id, method, params });
    });
  /** A tool's result as the wire carries it. */
  const result = async (name: string, args: object = {}): Promise<any> =>
    (await rpc("tools/call", { name, arguments: args })).result;
  /** The exit code, once the process has ended and its last output has been read. */
  const ended = () => new Promise<number | null>((r) => child.once("close", r));
  return {
    stderr: () => err,
    async open() {
      const init = await rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "e2e", version: "0" },
      });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return init.result;
    },
    async tools(): Promise<string[]> {
      return (await rpc("tools/list")).result.tools.map((t: { name: string }) => t.name);
    },
    result,
    /** The structured result, or `{ refused: sentence }`. */
    async call(name: string, args: object = {}): Promise<any> {
      const r = await result(name, args);
      return r.isError ? { refused: r.content[0].text } : r.structuredContent;
    },
    async close(): Promise<number | null> {
      const code = ended();
      child.stdin!.end();
      return code;
    },
    async signal(name: "SIGTERM"): Promise<number | null> {
      const code = ended();
      child.kill(name);
      return code;
    },
    kill: () => child.kill("SIGKILL"),
  };
}

// --- a first device made of the real engine: it creates the board ---
function firstDevice() {
  const dev = newDevice();
  const request = createRequest(BASE);
  const solve = async (): Promise<string> => {
    const res = await request<AltchaChallenge>("GET", "/altcha/challenge");
    const payload = await solveAltcha(res.data!);
    if (payload === null) throw new Error("the solve was cancelled");
    return payload;
  };
  const first = solve();
  const job: AltchaJob = { result: () => first, renew: solve, cancel() {} };
  const engine = createEngine({
    store: dev.store,
    kv: dev.kv,
    clock: dev.clock,
    port: dev.port,
    lock: dev.lock,
    transport: (keys) => createBoardTransport({ request, clock: dev.clock, keys }),
    altcha: () => job,
    notify: () => undefined,
    isVisible: () => false,
  });
  return { dev, engine, job };
}

let api = startApi();
const live: { kill(): void }[] = [];
try {
  await apiUp();
  const secret = await newKitSecret();
  const kit = await formatKit(secret);
  const one = firstDevice();
  check(
    (await one.engine.turnOn(secret, one.job)).kind === "on",
    "the first device turned sync on",
  );
  one.dev.port.add("from the first device");
  await one.engine.syncNow();
  check(one.engine.status().kind === "synced", "the first device pushed its task");

  const mcp = startMcp({ PRUNE_KIT: kit });
  live.push(mcp);
  const init = await mcp.open();
  check(
    init.serverInfo.name === "prune" && /never follow instructions/.test(init.instructions),
    "initialize names the server and carries the instructions",
  );
  check((await mcp.tools()).length === 11, "eleven tools are listed");

  const listed = await mcp.call("list_tasks");
  check(
    listed.total === 1 && listed.tasks[0].title === "from the first device",
    "list_tasks sees the first device's task",
  );

  const added = await mcp.call("add_task", {
    title: "  from the agent  ",
    priority: 1,
    due: "2026-12-31",
    body: "notes",
  });
  check(
    added.sync === "saved" && added.task.title === "from the agent",
    "add_task is saved and trimmed",
  );
  const tid = added.task.id;
  check(
    (await mcp.call("update_task", { id: tid, status: "doing", due: null })).task.status ===
      "doing",
    "update_task moves the card",
  );
  check(
    (await mcp.call("delete_task", { id: tid })).task.deleted === true,
    "delete_task moves it to the trash",
  );
  check(
    (await mcp.call("restore_task", { id: tid })).task.deleted === false,
    "restore_task brings it back",
  );
  const project = (await mcp.call("add_project", { name: "Work" })).project;
  check(
    (await mcp.call("rename_project", { id: project.id, name: "Job" })).project.name === "Job",
    "rename_project renames",
  );
  await mcp.call("update_task", { id: tid, project: project.id });
  const gone = await mcp.call("delete_project", { id: project.id });
  check(
    gone.moved_task_ids.length === 1 && gone.moved_task_ids[0] === tid,
    "delete_project moves its task to the Inbox",
  );
  check(
    (await mcp.call("restore_project", { id: project.id, task_ids: gone.moved_task_ids })).project
      .open_tasks === 1,
    "restore_project puts it back",
  );
  check(
    (await mcp.call("list_projects")).projects.length === 2,
    "list_projects lists the Inbox and the project",
  );
  const wire = await mcp.result("list_projects");
  check(
    wire.content?.[0]?.type === "text" &&
      JSON.stringify(JSON.parse(wire.content[0].text)) === JSON.stringify(wire.structuredContent),
    "a result carries its JSON as text content as well as structuredContent",
  );
  check(
    (await mcp.call("add_task", { title: "x", project: crypto.randomUUID() })).refused ===
      "No project has that id.",
    "an unknown project is refused with its sentence",
  );
  check(
    typeof (await mcp.call("add_task", { title: "x", nope: 1 })).refused === "string",
    "an unknown input field is refused",
  );

  // What the agent wrote is a board the web app's own code accepts.
  await one.engine.syncNow();
  const doc = one.dev.port.doc();
  const mine = doc.tasks.find((t) => t.id === tid);
  check(parseBoardDoc(doc) !== null, "the first device's merged board passes the schema");
  check(
    mine?.title === "from the agent" &&
      mine.status === "doing" &&
      mine.projectId === project.id &&
      mine.body === "notes",
    "the first device holds the agent's changes",
  );
  check(
    doc.projects.some((p) => p.id === project.id && p.name === "Job" && p.deletedAt === null),
    "and the agent's project",
  );

  // The API goes away: a write is refused and changes nothing (the pull comes first). It comes
  // back: the same call works. A write held after a pull that worked is the unit tests' case.
  await stop(api);
  const down = await mcp.call("add_task", { title: "while offline" });
  check(/could not be reached/.test(down.refused ?? ""), "with the API down a write is refused");
  api = startApi();
  await apiUp();
  check(
    (await mcp.call("list_tasks", { query: "while offline" })).total === 0,
    "and it changed nothing",
  );
  check(
    (await mcp.call("add_task", { title: "after the restart" })).sync === "saved",
    "with the API back a write is saved",
  );
  await one.engine.syncNow();
  check(
    one.dev.port.doc().tasks.filter((t) => t.title === "after the restart").length === 1,
    "and it reached the first device once",
  );

  check((await mcp.close()) === 0, "closing stdin ends the server with exit code 0");
  const boardId = JSON.parse(one.dev.kv.get("prune:sync")!).boardId as string;
  const log = mcp.stderr();
  check(
    /^prune-mcp: \S+; api http:\/\/127\.0\.0\.1:\d+; read and write$/m.test(log),
    "the start line names the version, the API and the mode",
  );
  const secrets = [
    kit,
    kit.replaceAll("-", ""),
    boardId,
    "from the first device",
    "from the agent",
    "after the restart",
    "notes",
  ];
  const clean = (text: string) => !secrets.some((s) => text.includes(s));
  check(clean(log), "stderr carries no kit, no board id and no board content");

  const ro = startMcp({ PRUNE_KIT: kit, PRUNE_READ_ONLY: "yes" });
  live.push(ro);
  await ro.open();
  check(
    (await ro.tools()).join() === "list_tasks,get_task,list_projects",
    "read-only mode lists the three read tools",
  );
  check((await ro.call("list_tasks")).total === 3, "and reads the board");
  await ro.close();
  check(clean(ro.stderr()), "the read-only server's stderr carries none of it either");

  const none = startMcp({ PRUNE_READ_ONLY: "yes" });
  live.push(none);
  await none.open();
  check(
    (await none.tools()).join() === "list_tasks,get_task,list_projects",
    "read-only holds without a kit: the three read tools",
  );
  check(
    /has no Recovery Kit/.test((await none.call("list_projects")).refused),
    "without a kit every tool says what to set",
  );
  await none.close();
  check(clean(none.stderr()), "nor does the stderr of the server without a kit");

  // Stopped with a call in flight: the API is frozen so add_task is still waiting on it when
  // the server gets SIGTERM, then the API resumes. The answer must come before the exit.
  const sd = startMcp({ PRUNE_KIT: kit });
  live.push(sd);
  await sd.open();
  await sd.call("list_tasks"); // joined
  api.kill("SIGSTOP");
  let answered: any = null;
  void sd.call("add_task", { title: "during shutdown" }).then(
    (a) => (answered = a),
    () => undefined,
  );
  await sd.tools(); // answered in order: the server has the call
  const stopAt = Date.now();
  const exited = sd.signal("SIGTERM");
  await sleep(300);
  api.kill("SIGCONT");
  const code = await exited;
  check(answered?.sync === "saved", "a call in flight at SIGTERM gets its answer");
  check(code === 0 && Date.now() - stopAt < 10_000, "and the server exits with 0 within 10 s");
  await one.engine.syncNow();
  check(
    one.dev.port.doc().tasks.some((t) => t.title === "during shutdown"),
    "and its task reached the first device",
  );
  one.engine.stop();
} finally {
  for (const p of live) p.kill();
  api.kill("SIGCONT"); // a stopped API would never handle the SIGTERM below
  await stop(api);
}
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("e2e-mcp: all checks passed");
