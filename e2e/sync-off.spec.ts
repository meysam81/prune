import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "./fixtures";

// The default build has no PUBLIC_API_URL: no sync entry, no sync code, no outside request.
test("the default build shows no Sync entry and talks only to its own origin", async ({ page }) => {
  const origins = new Set<string>();
  page.on("request", (req) => origins.add(new URL(req.url()).origin));
  await page.goto("/app/");
  await expect(page.getByRole("heading", { name: "Board", includeHidden: true })).toBeAttached();
  await expect(page.getByRole("button", { name: "Sync", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("sync-status")).toHaveCount(0);
  await page.getByRole("button", { name: "Data" }).click();
  await expect(page.getByText("Sync", { exact: false })).toHaveCount(0);
  expect([...origins]).toEqual(["http://localhost:14321"]);
});

// The opt-in claim: the default build ships no sync code. Without `sideEffects` in
// package.json the bundler keeps the whole sync graph, so this fails if that field goes.
// The markers are strings that only the crypto envelope, the signing code, the key derivation
// and the engine's lock contain; the sentences are the dialog's.
const SYNC_MARKERS = [
  "Ed25519",
  "AES-GCM",
  "Prune-Sig",
  "prune-sync-flow",
  "HKDF",
  "Sync needs a newer browser",
  "Recovery Kit",
  "prune-sync",
];

/**
 * The most JavaScript (bytes, all files under dist/_astro) the default build may ship. It is
 * today's size plus a small margin: raise it deliberately, in a change that says why the
 * default build grew, never to make this test pass.
 */
const DEFAULT_BUILD_JS_BUDGET = 240_000;

test("the default build ships no sync code", () => {
  const dir = "dist/_astro";
  const files = readdirSync(dir);
  expect(files.filter((f) => f.startsWith("worker-"))).toEqual([]);
  let total = 0;
  for (const f of files.filter((f) => f.endsWith(".js"))) {
    const text = readFileSync(`${dir}/${f}`, "utf8");
    total += Buffer.byteLength(text);
    for (const s of SYNC_MARKERS) expect(text.includes(s), `${s} in ${f}`).toBe(false);
  }
  expect(total, "JS bytes of the default build").toBeLessThanOrEqual(DEFAULT_BUILD_JS_BUDGET);
});
