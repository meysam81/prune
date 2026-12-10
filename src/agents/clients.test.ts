import { expect, test } from "vitest";
import { bundleUrl, clients, PACKAGE } from "./clients";

const KIT_SHAPE =
  /[0-9A-HJKMNP-TV-Z]{7}-[0-9A-HJKMNP-TV-Z]{7}-[0-9A-HJKMNP-TV-Z]{7}-[0-9A-HJKMNP-TV-Z]{7}/;

test("every command names the exact version and none holds a kit", () => {
  const all = clients("1.2.3");
  expect(all.map((c) => c.id)).toEqual([
    "claude-code",
    "claude-desktop",
    "cursor",
    "vscode",
    "codex",
    "gemini",
  ]);
  for (const c of all) {
    if (c.id !== "claude-desktop") expect(c.code, c.id).toContain(`${PACKAGE}@1.2.3`);
    expect(c.code, c.id).not.toContain("@latest");
    expect(c.code, c.id).not.toMatch(KIT_SHAPE);
    expect(c.code, c.id).not.toMatch(/PRUNE_KIT\s*[=:]\s*"?[0-9A-Z]{7}/);
  }
});

test("JSON snippets parse and TOML is the only other format", () => {
  for (const c of clients("1.2.3")) {
    if (c.lang === "json") expect(() => JSON.parse(c.code), c.id).not.toThrow();
    else expect(["sh", "toml"]).toContain(c.lang);
  }
});

test("the bundle is the release's own file", () => {
  expect(bundleUrl("1.2.3")).toBe(
    "https://github.com/meysam81/prune/releases/download/v1.2.3/prune-mcp_1.2.3.mcpb",
  );
  expect(clients("1.2.3").find((c) => c.id === "claude-desktop")!.code).toBe(bundleUrl("1.2.3"));
});
