import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("./stage-release-assets.sh", import.meta.url));

type Artifact = { name: string; type: string; path: string; goos?: string; goarch?: string };
type Dist = { artifacts: Artifact[]; files: Record<string, string>; checksums: string[] };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// A dist as goreleaser writes it for v0.1.0 (.goreleaser.yaml): each binary is
// listed twice, as the build output `prune` in its per-target directory and as
// the release asset that points at it; one SBOM per asset; checksums.txt
// covers the assets and the SBOMs.
function release(): Dist {
  const d: Dist = { artifacts: [], files: {}, checksums: [] };
  for (const arch of ["amd64", "arm64"]) addBinary(d, "linux", arch);
  return d;
}

function addBinary(d: Dist, os: string, arch: string) {
  const path = `dist/prune_${os}_${arch}/prune`;
  const asset = `prune_0.1.0_${os}_${arch}`;
  const sbom = `${asset}.sbom.spdx.json`;
  d.files[path] = `binary ${os} ${arch}`;
  d.files[`dist/${sbom}`] = `sbom ${os} ${arch}`;
  d.artifacts.push(
    { name: "prune", type: "Binary", path, goos: os, goarch: arch },
    { name: asset, type: "Binary", path, goos: os, goarch: arch },
    { name: sbom, type: "SBOM", path: `dist/${sbom}` },
  );
  d.checksums.push(`${sha(d.files[path])}  ${asset}`, `${sha(d.files[`dist/${sbom}`])}  ${sbom}`);
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// Everything under dir, path -> content, to prove the dist is never written.
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile())
      out[join(e.parentPath, e.name)] = readFileSync(join(e.parentPath, e.name), "utf8");
  }
  return out;
}

type Case = {
  name: string;
  change?: (d: Dist) => void;
  out?: string;
  outFile?: string;
  error?: RegExp;
};

const cases: Case[] = [
  { name: "stages both binaries beside checksums.txt" },
  {
    name: "refuses a dist without the amd64 binary",
    change: (d) => (d.artifacts = d.artifacts.filter((a) => a.name !== "prune_0.1.0_linux_amd64")),
    error: /one linux_amd64 binary/,
  },
  {
    name: "refuses an extra darwin binary",
    change: (d) => addBinary(d, "darwin", "arm64"),
    error: /unexpected binary/,
  },
  {
    name: "refuses a binary with no checksums line",
    change: (d) =>
      (d.checksums = d.checksums.filter((c) => !c.endsWith("  prune_0.1.0_linux_arm64"))),
    error: /no line for prune_0\.1\.0_linux_arm64/,
  },
  {
    name: "refuses a checksums line with no artifact",
    change: (d) => d.checksums.push(`${sha("src")}  prune_0.1.0_source.tar.gz`),
    error: /prune_0\.1\.0_source\.tar\.gz/,
  },
  {
    name: "refuses a checksums line listed twice",
    change: (d) => d.checksums.push(d.checksums[0]),
    error: /more than once/,
  },
  { name: "refuses a non-empty out dir", outFile: "stale", error: /not empty/ },
  { name: "refuses an out dir inside the dist", out: "dist/stage", error: /inside/ },
];

test.each(cases)("$name", ({ change, out = "out", outFile, error }) => {
  const d = release();
  change?.(d);
  const root = mkdtempSync(join(tmpdir(), "stage-release-assets-"));
  roots.push(root);
  for (const [path, content] of Object.entries(d.files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  writeFileSync(join(root, "dist/artifacts.json"), JSON.stringify(d.artifacts));
  writeFileSync(join(root, "dist/checksums.txt"), d.checksums.join("\n") + "\n");
  if (outFile) {
    mkdirSync(join(root, out), { recursive: true });
    writeFileSync(join(root, out, outFile), "");
  }
  const before = snapshot(join(root, "dist"));

  const r = spawnSync("bash", [script, "dist", out], { cwd: root, encoding: "utf8" });

  expect(snapshot(join(root, "dist"))).toEqual(before);
  if (error) {
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toMatch(error);
    // Fails before writing: the out dir holds only what was there.
    const left = existsSync(join(root, out)) ? readdirSync(join(root, out)) : [];
    expect(left).toEqual(outFile ? [outFile] : []);
    return;
  }
  expect(r.status, r.stderr).toBe(0);
  expect(readdirSync(join(root, out)).sort()).toEqual([
    "checksums.txt",
    "prune_0.1.0_linux_amd64",
    "prune_0.1.0_linux_arm64",
  ]);
  for (const arch of ["amd64", "arm64"]) {
    expect(readFileSync(join(root, out, `prune_0.1.0_linux_${arch}`), "utf8")).toBe(
      `binary linux ${arch}`,
    );
  }
  expect(readFileSync(join(root, out, "checksums.txt"), "utf8")).toBe(
    d.checksums.join("\n") + "\n",
  );
});
