import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { brokenDevice } from "../mcp/src/device";
import { tools } from "../mcp/src/tools";
import { bundleUrl } from "../src/agents/clients";

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const pkg = json("mcp/package.json");
const manifest = json("mcp/manifest.json");
const server = json("mcp/server.json");

test("the package is publishable and ships two files, with no dependency", () => {
  expect(pkg.name).toBe("@prune-day/mcp");
  expect(pkg.private).toBeUndefined();
  expect(pkg.dependencies).toBeUndefined();
  expect(pkg.optionalDependencies).toBeUndefined();
  expect(pkg.peerDependencies).toBeUndefined();
  expect(pkg.scripts).toBeUndefined();
  expect(pkg.type).toBe("module");
  expect(pkg.bin).toEqual({ "prune-mcp": "dist/prune-mcp.js" });
  expect(pkg.files).toEqual(["dist/prune-mcp.js", "dist/THIRD_PARTY_LICENSES.txt"]);
  expect(pkg.engines.node).toBe(">=22");
  expect(pkg.license).toBe("AGPL-3.0-only");
  expect(pkg.repository).toEqual({
    type: "git",
    url: "git+https://github.com/meysam81/prune.git",
    directory: "mcp",
  });
});

test("the Claude Desktop manifest names the same version, the same tools and a secret kit", () => {
  expect(manifest.version).toBe(pkg.version);
  expect(manifest.license).toBe(pkg.license);
  expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual(
    tools(brokenDevice("noKit")).map((t) => t.name),
  );
  expect(manifest.server).toMatchObject({ type: "node", entry_point: "server/prune-mcp.js" });
  expect(manifest.server.mcp_config.command).toBe("node");
  expect(manifest.server.mcp_config.args).toEqual(["${__dirname}/server/prune-mcp.js"]);
  expect(manifest.server.mcp_config.env).toEqual({
    PRUNE_KIT: "${user_config.recovery_kit}",
    PRUNE_READ_ONLY: "${user_config.read_only}",
  });
  expect(manifest.user_config.recovery_kit).toMatchObject({ sensitive: true, required: true });
  expect(manifest.user_config.read_only).toMatchObject({ type: "boolean", default: false });
  expect(manifest.compatibility.runtimes.node).toBe(`${pkg.engines.node}.0.0`);
  expect(manifest.privacy_policies).toEqual(["https://prune.day/privacy/"]);
});

test("the registry entry is this package under this repository's name", () => {
  expect(server.name).toBe(pkg.mcpName);
  expect(server.name).toBe("io.github.meysam81/prune");
  expect(server.description.length).toBeLessThanOrEqual(100);
  const [npm, mcpb] = server.packages;
  expect(npm).toMatchObject({ registryType: "npm", identifier: pkg.name });
  const vars = npm.environmentVariables as {
    name: string;
    isSecret: boolean;
    isRequired: boolean;
  }[];
  expect(vars.map((v) => v.name)).toEqual([
    "PRUNE_KIT",
    "PRUNE_KIT_FILE",
    "PRUNE_READ_ONLY",
    "PRUNE_API_URL",
  ]);
  expect(vars.filter((v) => v.isSecret).map((v) => v.name)).toEqual(["PRUNE_KIT"]);
  expect(vars.filter((v) => v.isRequired === true).map((v) => v.name)).toEqual([]);
  expect(mcpb.registryType).toBe("mcpb");
  // The release fills these in (scripts/mcp-server-json.sh); the repository holds placeholders.
  expect([server.version, npm.version]).toEqual(["0.0.0", "0.0.0"]);
  expect(mcpb.fileSha256).toMatch(/^0{64}$/);
});

test("a release's registry entry links the bundle the agents page links", () => {
  const sha = "0123456789abcdef".repeat(4);
  const entry = JSON.parse(
    execFileSync("bash", ["scripts/mcp-server-json.sh", "1.2.3", sha], { encoding: "utf8" }),
  );
  const [npm, mcpb] = entry.packages;
  expect(mcpb).toMatchObject({
    registryType: "mcpb",
    identifier: bundleUrl("1.2.3"),
    fileSha256: sha,
  });
  expect(npm.registryType).toBe("npm");
  expect([entry.version, npm.version]).toEqual(["1.2.3", "1.2.3"]);
});
