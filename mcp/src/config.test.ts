import { expect, test } from "vitest";
import { formatKit } from "../../src/sync/crypto/kit";
import { testSecret } from "../../src/sync/engine/test-support";
import { DEFAULT_API, loadConfig } from "./config";

const deps = (files: Record<string, string> = {}, nodeVersion = "24.1.0") => ({
  nodeVersion,
  readFile(path: string) {
    const text = files[path];
    if (text === undefined) throw new Error("ENOENT");
    return text;
  },
});
const kit = async () => formatKit(await testSecret(0));

test("the kit comes from PRUNE_KIT or PRUNE_KIT_FILE, exactly one", async () => {
  const k = await kit();
  expect(await loadConfig({}, deps())).toMatchObject({ ok: false, code: "noKit" });
  expect(await loadConfig({ PRUNE_KIT: "  " }, deps())).toMatchObject({ code: "noKit" });
  expect(await loadConfig({ PRUNE_KIT: k, PRUNE_KIT_FILE: "/k" }, deps({ "/k": k }))).toMatchObject(
    {
      code: "twoKits",
    },
  );
  expect(await loadConfig({ PRUNE_KIT_FILE: "/missing" }, deps())).toMatchObject({
    code: "kitFile",
  });
  expect(await loadConfig({ PRUNE_KIT: "not a kit" }, deps())).toMatchObject({ code: "badKit" });

  const fromEnv = await loadConfig({ PRUNE_KIT: k.toLowerCase() }, deps());
  const fromFile = await loadConfig({ PRUNE_KIT_FILE: "/k" }, deps({ "/k": `\n ${k} \n` }));
  expect(fromEnv.ok && fromFile.ok && [...fromEnv.secret]).toEqual([...(await testSecret(0))]);
  expect(fromFile.ok && [...fromFile.secret]).toEqual([...(await testSecret(0))]);
});

test("PRUNE_KIT leaves the environment once read, whatever the outcome", async () => {
  const good = { PRUNE_KIT: await kit() };
  await loadConfig(good, deps());
  expect("PRUNE_KIT" in good).toBe(false);
  const bad = { PRUNE_KIT: "x", PRUNE_API_URL: "nope" };
  await loadConfig(bad, deps());
  expect("PRUNE_KIT" in bad).toBe(false);
});

test("the API origin defaults to the official one and follows the site's origin rule", async () => {
  const k = await kit();
  expect(await loadConfig({ PRUNE_KIT: k }, deps())).toMatchObject({ ok: true, base: DEFAULT_API });
  expect(
    await loadConfig({ PRUNE_KIT: k, PRUNE_API_URL: " http://127.0.0.1:18080 " }, deps()),
  ).toMatchObject({ ok: true, base: "http://127.0.0.1:18080" });
  for (const url of ["http://example.com", "same-origin", "https://api.example.com/x", "nope"]) {
    expect(await loadConfig({ PRUNE_KIT: k, PRUNE_API_URL: url }, deps())).toMatchObject({
      ok: false,
      code: "badApi",
    });
  }
});

test("read-only is any value but empty, 0 or false, and is known even when the configuration is unusable", async () => {
  const k = await kit();
  for (const [value, want] of [
    ["1", true],
    ["true", true],
    ["yes", true],
    ["on", true],
    ["TRUE", true],
    [" 1 ", true],
    ["enabled", true],
    [undefined, false],
    ["", false],
    ["0", false],
    ["false", false],
    ["False", false],
    [" 0 ", false],
  ] as const) {
    expect(await loadConfig({ PRUNE_KIT: k, PRUNE_READ_ONLY: value }, deps())).toMatchObject({
      readOnly: want,
    });
  }
  expect(await loadConfig({ PRUNE_READ_ONLY: "1" }, deps())).toMatchObject({
    ok: false,
    readOnly: true,
  });
});

test("a Node older than 22 is refused before anything else", async () => {
  // Without a kit, or with a malformed API origin, the old Node is still what is reported.
  for (const env of [{ PRUNE_KIT: await kit() }, {}, { PRUNE_API_URL: "nope" }]) {
    expect(await loadConfig(env, deps({}, "20.19.0"))).toMatchObject({
      ok: false,
      code: "runtime",
    });
  }
});
