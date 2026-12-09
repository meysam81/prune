import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

// The privacy page describes the official hosting only in a build that names an operator.
// Each case builds the site into its own directory, with a clean environment. The directory is
// inside the repository: the build moves files and cannot cross devices.
const OPERATOR = {
  PUBLIC_OPERATOR_NAME: "Developer Friendly OÜ",
  PUBLIC_CONTACT_EMAIL: "privacy@dmarcguard.io",
  PUBLIC_OPERATOR_DETAILS:
    "registry code 16511866, Jõe tn 3-304, Kesklinna linnaosa, 10151 Tallinn, Harju maakond, Estonia",
};
const NO_OPERATOR_SENTENCE =
  "Whoever runs this copy decides where it is hosted, what its server logs and how long backups are kept. Ask them.";
const HOSTING_NAMES = ["Cloudflare", "GitHub", "Hetzner", "Wasabi"];
const OFFICIAL_SENTENCES = [
  "The edge keeps access logs with IP addresses.",
  "The access log also keeps your browser's name and version.",
  "Access logs are kept for up to 12 months. Backups are kept for about 5 weeks.",
  "Hetzner hosts the server that runs the sync API, its database and the proxy in front of it, and the server that keeps the access logs. Wasabi stores the backups, which are encrypted before they leave the server.",
  "GitHub's own logs record visitor IP addresses: see GitHub's privacy statement. Cloudflare hosts the DNS zone and proxies the API.",
  "What we and Cloudflare can see",
];
// True of the software in every build.
const EVERY_BUILD = [
  "For each synced board the server stores",
  "We cannot read a board, cannot recover one and cannot contact its owner.",
  "never used again in the 30 days after it was created",
  "No cookies, no ads, no third-party scripts; fonts come from this site.",
  "No analytics.",
  "You can delete your synced board yourself at any time from the sync dialog.",
  "recent request counts per network address and per board in memory",
];

const dirs: string[] = [];
function privacyText(extra: Record<string, string>): string {
  const out = mkdtempSync(join(process.cwd(), "node_modules", ".prune-privacy-"));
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
  expect(r.status, r.stderr + r.stdout).toBe(0);
  return readFileSync(join(out, "privacy", "index.html"), "utf8")
    .split(/<[^>]*>/)
    .join("")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ");
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("the privacy page by build", () => {
  test("the official build (an operator) has every hosting sentence", () => {
    const text = privacyText(OPERATOR);
    for (const s of [...OFFICIAL_SENTENCES, ...EVERY_BUILD]) expect(text, s).toContain(s);
    expect(text).not.toContain(NO_OPERATOR_SENTENCE);
  }, 120_000);

  test.each([
    ["the default build", {}],
    ["a same-origin build without an operator", { PUBLIC_API_URL: "same-origin" }],
  ])(
    "%s names no host and says whoever runs the copy decides",
    (_n, env) => {
      const text = privacyText(env);
      for (const name of HOSTING_NAMES) expect(text, name).not.toContain(name);
      expect(text).not.toContain("access log");
      expect(text).not.toContain("Backups are kept");
      expect(text.split(NO_OPERATOR_SENTENCE)).toHaveLength(2);
      for (const s of EVERY_BUILD) expect(text, s).toContain(s);
    },
    120_000,
  );
});
