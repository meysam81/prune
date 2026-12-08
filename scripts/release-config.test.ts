import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Section {
  type: string;
  section: string;
  hidden?: boolean;
}

const config = JSON.parse(readFileSync("release-please-config.json", "utf8")) as {
  "changelog-sections": Section[];
  packages: Record<string, { "initial-version"?: string }>;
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
});
