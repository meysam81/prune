import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Section {
  type: string;
  section: string;
  hidden?: boolean;
}

const config = JSON.parse(readFileSync("release-please-config.json", "utf8")) as {
  "changelog-sections": Section[];
  packages: Record<
    string,
    {
      "initial-version"?: string;
      "extra-files"?: { type: string; path: string; jsonpath?: string }[];
    }
  >;
};

describe("release-please-config.json", () => {
  it("makes the first release 0.1.0", () => {
    expect(config.packages["."]["initial-version"]).toBe("0.1.0");
  });

  it("releases only for features, fixes, performance, reverts and dependency builds", () => {
    const visible = config["changelog-sections"].filter((s) => !s.hidden).map((s) => s.type);
    expect(visible.sort()).toEqual(["build", "deps", "feat", "fix", "perf", "revert"]);
  });

  it("hides docs, ci, chore, test, style and refactor", () => {
    const hidden = config["changelog-sections"].filter((s) => s.hidden).map((s) => s.type);
    expect(hidden.sort()).toEqual(["chore", "ci", "docs", "refactor", "style", "test"]);
  });

  const released = (
    JSON.parse(readFileSync(".release-please-manifest.json", "utf8")) as Record<string, string>
  )["."];
  const extra = config.packages["."]["extra-files"] ?? [];

  it("bumps the MCP server's version wherever it is written", () => {
    expect(extra).toEqual([
      { type: "json", path: "mcp/package.json", jsonpath: "$.version" },
      { type: "json", path: "mcp/manifest.json", jsonpath: "$.version" },
      { type: "generic", path: "README.md" },
      { type: "generic", path: "mcp/README.md" },
    ]);
  });

  it("finds that version in each of those files today", () => {
    for (const f of extra.filter((e) => e.type === "json")) {
      expect(JSON.parse(readFileSync(f.path, "utf8")).version, f.path).toBe(released);
    }
    for (const f of extra.filter((e) => e.type === "generic")) {
      const text = readFileSync(f.path, "utf8");
      const block = /x-release-please-start-version[^]*?x-release-please-end/.exec(text)?.[0];
      expect(block, `${f.path} has no marked block`).toBeDefined();
      expect(block, f.path).toContain(`@prune-day/mcp@${released}`);
      // A version outside a marked block would never be bumped (0.0.0 is the placeholder, not a release).
      expect(text.replace(block!, ""), f.path).not.toMatch(/@prune-day\/mcp@(?!0\.0\.0\b)\d/);
    }
  });
});
