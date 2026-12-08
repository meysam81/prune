import { describe, test, expect, vi, afterEach } from "vitest";
import { asNonExtractable, newDek } from "./keys";
import { lockDek, memoryDeviceStore, supportsSync, unlockDek } from "./device";
import { flipped, sameKey } from "./test-helpers";

const ACCOUNT = "0J8K4Z7XQ2M3R";
const KID = "Y1VMKYAGF4BYJE1J8N8V8HNX9W";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("device lock (memory store)", () => {
  test("lockDek then unlockDek gives the same key, non-extractable, with its kid and kgen", async () => {
    const store = memoryDeviceStore();
    const dek = await newDek();
    await lockDek(store, { dek, accountId: ACCOUNT, kid: KID, kgen: 3 });

    const got = await unlockDek(store, ACCOUNT);
    expect(got).not.toBeNull();
    expect(got!.kid).toBe(KID);
    expect(got!.kgen).toBe(3);
    expect(got!.dek.extractable).toBe(false);
    expect(await sameKey(dek, got!.dek)).toBe(true);

    const record = await store.load();
    expect(record!.deviceKey.extractable).toBe(false);
    expect(record!.n).toHaveLength(12);
    expect(record!.ct).toHaveLength(48);
  });

  test("an extractable DEK only when asked for", async () => {
    const store = memoryDeviceStore();
    const dek = await newDek();
    await lockDek(store, { dek, accountId: ACCOUNT, kid: KID, kgen: 1 });
    const got = await unlockDek(store, ACCOUNT, { extractable: true });
    expect(got!.dek.extractable).toBe(true);
    expect(await sameKey(dek, got!.dek)).toBe(true);
  });

  test("another account, an empty store or a cleared store gives null", async () => {
    const store = memoryDeviceStore();
    expect(await unlockDek(store, ACCOUNT)).toBeNull();
    await lockDek(store, { dek: await newDek(), accountId: ACCOUNT, kid: KID, kgen: 1 });
    expect(await unlockDek(store, "0J8K4Z7XQ2M3S")).toBeNull();
    await store.clear();
    expect(await store.load()).toBeNull();
    expect(await unlockDek(store, ACCOUNT)).toBeNull();
  });

  test("a second lockDek replaces the device key and the DEK", async () => {
    const store = memoryDeviceStore();
    await lockDek(store, { dek: await newDek(), accountId: ACCOUNT, kid: KID, kgen: 1 });
    const first = await store.load();
    const dek2 = await newDek();
    await lockDek(store, { dek: dek2, accountId: ACCOUNT, kid: "NEWKID", kgen: 2 });
    const second = await store.load();
    expect(second!.deviceKey).not.toBe(first!.deviceKey);

    // The old device key cannot open the new record: the key is fresh, not reused.
    await store.save({ ...second!, deviceKey: first!.deviceKey });
    expect(await unlockDek(store, ACCOUNT)).toBeNull();
    await store.save(second!);
    const got = await unlockDek(store, ACCOUNT);
    expect(got!.kid).toBe("NEWKID");
    expect(got!.kgen).toBe(2);
    expect(await sameKey(dek2, got!.dek)).toBe(true);
  });

  test("a damaged record, or one whose kid or kgen was changed, gives null", async () => {
    const store = memoryDeviceStore();
    await lockDek(store, { dek: await newDek(), accountId: ACCOUNT, kid: KID, kgen: 1 });
    const record = (await store.load())!;
    for (const bent of [
      { ...record, ct: flipped(record.ct, 0) },
      { ...record, kid: "Y1VMKYAGF4BYJE1J8N8V8HNX90" },
      { ...record, kgen: 2 },
    ]) {
      await store.save(bent);
      expect(await unlockDek(store, ACCOUNT)).toBeNull();
    }
  });

  test("locking needs the DEK extractable (the brief window of adding a wrapper)", async () => {
    const store = memoryDeviceStore();
    const locked = await asNonExtractable(await newDek());
    await expect(
      lockDek(store, { dek: locked, accountId: ACCOUNT, kid: KID, kgen: 1 }),
    ).rejects.toThrow();
    expect(await store.load()).toBeNull();
  });
});

describe("supportsSync", () => {
  test("false without IndexedDB (as in Node)", async () => {
    expect(await supportsSync()).toBe(false);
  });

  test("true with IndexedDB and Ed25519", async () => {
    vi.stubGlobal("indexedDB", {});
    expect(await supportsSync()).toBe(true);
  });

  test("false when Ed25519 cannot be imported", async () => {
    vi.stubGlobal("indexedDB", {});
    vi.spyOn(crypto.subtle, "importKey").mockRejectedValue(
      new DOMException("no", "NotSupportedError"),
    );
    expect(await supportsSync()).toBe(false);
  });
});
