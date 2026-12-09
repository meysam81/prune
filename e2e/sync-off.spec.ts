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
test("the default build ships no sync code", () => {
  const dir = "dist/_astro";
  const files = readdirSync(dir);
  expect(files.filter((f) => f.startsWith("worker-"))).toEqual([]);
  const sentences = ["Sync needs a newer browser", "Recovery Kit", "prune-sync"];
  for (const f of files.filter((f) => f.endsWith(".js"))) {
    const text = readFileSync(`${dir}/${f}`, "utf8");
    for (const s of sentences) expect(text.includes(s), `${s} in ${f}`).toBe(false);
  }
});
