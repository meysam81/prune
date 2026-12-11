import { expect, test } from "vitest";
import { SITE } from "../../shared/site";
import { bundleUrl, clients, PACKAGE } from "./clients";

const KIT_SHAPE =
  /[0-9A-HJKMNP-TV-Z]{7}-[0-9A-HJKMNP-TV-Z]{7}-[0-9A-HJKMNP-TV-Z]{7}-[0-9A-HJKMNP-TV-Z]{7}/;

const all = clients("1.2.3", SITE.api);
const jsonSetups = all.filter((c) => ["claude-code", "cursor", "vscode", "gemini"].includes(c.id));

interface Parsed {
  mcpServers: { prune: { args: string[]; env: Record<string, string> } };
}

test("every command names the exact version and none holds a kit", () => {
  expect(all.map((c) => c.id)).toEqual([
    "claude-code",
    "claude-desktop",
    "cursor",
    "vscode",
    "codex",
    "gemini",
  ]);
  for (const c of all) {
    for (const text of [c.code, c.readOnly]) {
      if (text === null) continue;
      if (c.id !== "claude-desktop") expect(text, c.id).toContain(`${PACKAGE}@1.2.3`);
      expect(text, c.id).not.toContain("@latest");
      expect(text, c.id).not.toMatch(KIT_SHAPE);
    }
  }
});

test("the JSON setups pass the kit by reference, and read-only adds one variable", () => {
  expect(jsonSetups).toHaveLength(4);
  for (const c of jsonSetups) {
    const plain = (JSON.parse(c.code) as Parsed).mcpServers.prune;
    expect(plain.args, c.id).toEqual(["-y", "@prune-day/mcp@1.2.3"]);
    expect(Object.keys(plain.env), c.id).toEqual(["PRUNE_KIT"]);
    expect(plain.env.PRUNE_KIT, c.id).toContain("PRUNE_KIT");
    expect(plain.env.PRUNE_KIT, c.id).toContain("$");

    const ro = (JSON.parse(c.readOnly!) as Parsed).mcpServers.prune;
    expect(ro.args, c.id).toEqual(plain.args);
    expect(ro.env.PRUNE_KIT, c.id).toBe(plain.env.PRUNE_KIT);
    expect(ro.env.PRUNE_READ_ONLY, c.id).toBe("1");
  }
});

test("Codex adds the variable in its own table; Claude Desktop has its own switch", () => {
  const codex = all.find((c) => c.id === "codex")!;
  expect(codex.code).not.toContain("PRUNE_READ_ONLY");
  expect(codex.readOnly).toBe(`${codex.code}\n\n[mcp_servers.prune.env]\nPRUNE_READ_ONLY = "1"`);
  expect(all.find((c) => c.id === "claude-desktop")!.readOnly).toBeNull();
});

test("the bundle is the release's own file", () => {
  expect(bundleUrl("1.2.3")).toBe(
    "https://github.com/meysam81/prune/releases/download/v1.2.3/prune-mcp_1.2.3.mcpb",
  );
  expect(clients("1.2.3", SITE.api).find((c) => c.id === "claude-desktop")!.code).toBe(
    bundleUrl("1.2.3"),
  );
});

test("a build with its own API names it in every setup and offers no bundle", () => {
  const own = "https://sync.example.org";
  const theirs = clients("1.2.3", own);
  expect(theirs.map((c) => c.id)).toEqual(["claude-code", "cursor", "vscode", "codex", "gemini"]);
  for (const c of theirs.filter((x) => x.id !== "codex")) {
    const plain = (JSON.parse(c.code) as Parsed).mcpServers.prune;
    expect(Object.keys(plain.env), c.id).toEqual(["PRUNE_KIT", "PRUNE_API_URL"]);
    expect(plain.env.PRUNE_API_URL, c.id).toBe(own);
    const ro = (JSON.parse(c.readOnly!) as Parsed).mcpServers.prune;
    expect(Object.keys(ro.env), c.id).toEqual(["PRUNE_KIT", "PRUNE_API_URL", "PRUNE_READ_ONLY"]);
    expect(ro.env.PRUNE_API_URL, c.id).toBe(own);
  }
  const codex = theirs.find((c) => c.id === "codex")!;
  const table = `\n\n[mcp_servers.prune.env]\nPRUNE_API_URL = "${own}"`;
  expect(codex.code.endsWith(table)).toBe(true);
  expect(codex.readOnly!.endsWith(`${table}\nPRUNE_READ_ONLY = "1"`)).toBe(true);
  for (const c of all) {
    expect(c.code, c.id).not.toContain("PRUNE_API_URL");
    expect(c.readOnly ?? "", c.id).not.toContain("PRUNE_API_URL");
  }
});
