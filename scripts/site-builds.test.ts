import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
  "You can delete your synced board yourself at any time from the sync dialog.",
  "recent request counts per network address and per board in memory",
];

const NO_ANALYTICS = "No analytics.";
const ANALYTICS = {
  PUBLIC_POSTHOG_KEY: "phc_test",
  PUBLIC_POSTHOG_HOST: "https://t.example.com",
};
const ANALYTICS_SENTENCES = [
  "Visit statistics",
  "We count visits to see how prune is used. Each page view sends PostHog, hosted in the EU: the page's address and title, the page you came from, your browser and operating system, your language and time zone, your screen and window size, the time, how fast the page loaded, how long you stayed and how far you scrolled. Nothing you type, no task or project, and no click is sent.",
  "No cookie is set and nothing is stored in your browser for this. To tell one visitor from another, PostHog's server combines your IP address and browser name with a secret that changes every day, and keeps only the result. The IP address itself is not stored, and visits on different days cannot be linked. We only look at totals.",
];

const dirs: string[] = [];
interface Built {
  text: string;
  /** The page's Content-Security-Policy, as its directives. */
  csp: string[];
  /** Every script the build ships, joined. */
  js: string;
}
function privacyText(extra: Record<string, string>): string {
  return build(extra).text;
}
/** Builds the site into its own directory, with a clean environment plus `extra`. */
function buildSite(extra: Record<string, string>): {
  out: string;
  status: number | null;
  output: string;
} {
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
  return { out, status: r.status, output: r.stderr + r.stdout };
}
/** A page's text: tags gone, apostrophes decoded, whitespace collapsed. */
const textOf = (html: string): string =>
  html
    .split(/<[^>]*>/)
    .join("")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ");
/** A page's Content-Security-Policy, as its directives. */
const cspOf = (html: string): string[] =>
  (/http-equiv="content-security-policy" content="([^"]*)"/.exec(html)?.[1] ?? "")
    .split(";")
    .map((d) => d.trim());

function build(extra: Record<string, string>): Built {
  const { out, status, output } = buildSite(extra);
  expect(status, output).toBe(0);
  const html = readFileSync(join(out, "privacy", "index.html"), "utf8");
  const astro = join(out, "_astro");
  return {
    text: textOf(html),
    csp: cspOf(html),
    js: readdirSync(astro)
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(join(astro, f), "utf8"))
      .join("\n"),
  };
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("the privacy page by build", () => {
  test("the official build (an operator) has every hosting sentence", () => {
    const { text, csp, js } = build(OPERATOR);
    for (const s of [...OFFICIAL_SENTENCES, ...EVERY_BUILD, NO_ANALYTICS])
      expect(text, s).toContain(s);
    expect(text).not.toContain(NO_OPERATOR_SENTENCE);
    expect(text).not.toContain("PostHog");
    expect(csp).toContain("connect-src 'self'");
    expect(js.toLowerCase()).not.toContain("posthog");
  }, 120_000);

  test("a build with analytics says what is counted, and only connects to the host", () => {
    const { text, csp, js } = build({ ...OPERATOR, ...ANALYTICS });
    for (const s of [...OFFICIAL_SENTENCES, ...EVERY_BUILD, ...ANALYTICS_SENTENCES])
      expect(text, s).toContain(s);
    expect(text).toContain("PostHog (EU) receives the visit statistics.");
    expect(text).not.toContain(NO_ANALYTICS);
    expect(csp).toContain("connect-src 'self' https://t.example.com");
    const scriptSrc = csp.find((d) => d.startsWith("script-src")) ?? "";
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).not.toContain("t.example.com");
    expect(scriptSrc).not.toContain("unsafe");
    expect(js).toContain("phc_test");
    // The bundle never asks the host for code: no path under PostHog's /static/.
    expect(js).not.toContain("/static/");
  }, 120_000);

  test("analytics without an operator names PostHog and no other host", () => {
    const text = privacyText(ANALYTICS);
    for (const s of ANALYTICS_SENTENCES) expect(text, s).toContain(s);
    expect(text).not.toContain(NO_ANALYTICS);
    for (const name of HOSTING_NAMES) expect(text, name).not.toContain(name);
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
      for (const s of [...EVERY_BUILD, NO_ANALYTICS]) expect(text, s).toContain(s);
      expect(text).not.toContain("PostHog");
    },
    120_000,
  );
});

// In this file on purpose: the cases of one file run one after another, so these builds add
// no site build running beside the others.
describe("the agents page by build", () => {
  const read = (out: string, ...path: string[]) => readFileSync(join(out, ...path), "utf8");
  const directive = (html: string, name: string) =>
    cspOf(html).find((d) => d.startsWith(`${name} `)) ?? "";

  test("a build that names a version has the page, the link and the llms.txt line", () => {
    const b = buildSite({
      PUBLIC_MCP_VERSION: "1.2.3",
      PUBLIC_API_URL: "https://api.prune.day",
    });
    expect(b.status, b.output).toBe(0);
    const html = read(b.out, "agents", "index.html");
    const text = textOf(html);
    expect(html.match(/@prune-day\/mcp@1\.2\.3/g)).toHaveLength(10);
    expect(text).toContain("PRUNE_READ_ONLY");
    expect(html).not.toContain("@latest");
    expect(html).not.toContain("PRUNE_API_URL");
    // The official API: the bundle is offered.
    expect(html).toContain("/releases/download/v1.2.3/prune-mcp_1.2.3.mcpb");
    // The page runs nothing and talks to nobody: no script of its own, and the privacy page's connect-src.
    expect(html).not.toContain("<script");
    const connect = directive(html, "connect-src");
    const privacyConnect = directive(read(b.out, "privacy", "index.html"), "connect-src");
    expect(connect).not.toBe("");
    expect(privacyConnect).not.toBe("");
    expect(connect).toBe(privacyConnect);
    expect(directive(html, "script-src")).not.toBe("");
    expect(directive(html, "script-src")).not.toContain("unsafe");
    for (const s of [
      "Why it runs on your computer",
      "Assistants that only run on the web or on a phone cannot use it.",
      "Your assistant's provider sees the tasks the assistant reads.",
      "It cannot empty the Trash, delete your board or change your Recovery Kit.",
      "It cannot read your tasks.",
      "That lowers the risk and does not remove it",
      "no tool gives it to the assistant",
      "As the privacy page says of code delivered over the web",
      "Claude Desktop asks for your Recovery Kit",
    ])
      expect(text, s).toContain(s);
    expect(read(b.out, "index.html")).toContain('href="/agents/"');
    expect(read(b.out, "llms.txt")).toContain("/agents/): connect an AI assistant");
  }, 120_000);

  test("a build without it has none of them", () => {
    const b = buildSite({});
    expect(b.status, b.output).toBe(0);
    expect(existsSync(join(b.out, "agents"))).toBe(false);
    expect(read(b.out, "index.html")).not.toContain("/agents/");
    const llms = read(b.out, "llms.txt");
    expect(llms).not.toContain("/agents/");
    expect(llms.startsWith("# prune\n\n> ")).toBe(true);
  }, 120_000);

  test("a malformed version stops the build", () => {
    const b = buildSite({ PUBLIC_MCP_VERSION: "v1.2.3" });
    expect(b.status).not.toBe(0);
    expect(b.output).toContain("PUBLIC_MCP_VERSION must be a plain version like 1.2.3.");
  }, 120_000);
});
