import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

// Builds the site into its own directory with a clean environment, for tests of what a build
// with given variables ships. The directory is inside the repository: the build moves files
// and cannot cross devices.
const dirs: string[] = [];

/** Runs the build and reports how it ended: for the cases where the build must stop. */
export function tryBuild(extra: Record<string, string>): {
  out: string;
  status: number | null;
  output: string;
} {
  const out = mkdtempSync(join(process.cwd(), "node_modules", ".prune-build-"));
  dirs.push(out);
  const r = spawnSync("bunx", ["astro", "build", "--outDir", out], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      SITE_URL: "http://localhost:4321",
      ...extra,
    },
    encoding: "utf8",
  });
  return { out, status: r.status, output: r.stderr + r.stdout };
}

/** The build's output directory; the build must succeed. */
export function buildSite(extra: Record<string, string>): string {
  const { out, status, output } = tryBuild(extra);
  expect(status, output).toBe(0);
  return out;
}

export const readBuilt = (out: string, file: string): string =>
  readFileSync(join(out, file), "utf8");

export const removeBuilds = (): void =>
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));

export const OPERATOR = {
  PUBLIC_OPERATOR_NAME: "Developer Friendly OÜ",
  PUBLIC_CONTACT_EMAIL: "privacy@dmarcguard.io",
  PUBLIC_OPERATOR_DETAILS:
    "registry code 16511866, Jõe tn 3-304, Kesklinna linnaosa, 10151 Tallinn, Harju maakond, Estonia",
};
