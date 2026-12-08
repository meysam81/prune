// Literal pins of every AAD layout at its call sites, so a change to one can never
// pass as a self-consistent round trip. Stored labels and envelopes must stay readable.
import { describe, test, expect } from "vitest";
import { toDoc } from "../../board/lib/model";
import { boardOf } from "../../board/lib/test-fixtures";
import { b64u, unb64u, utf8 } from "./bytes";
import { newDek } from "./keys";
import { openLabel, sealLabel } from "./label";
import { memoryDeviceStore, unlockDek } from "./device";
import { openBoard, padPlain, sealBoard } from "./envelope";

const ACCOUNT = "0J8K4Z7XQ2M3R";
const KID = "Y1VMKYAGF4BYJE1J8N8V8HNX9W";
const ZERO_NONCE = new Uint8Array(12);

describe("labels: prune/v1/label 0 accountId 0 kid 0 uint32be(kgen)", () => {
  test("a label relabelled to the current kid or kgen does not open", async () => {
    const dek = await newDek();
    const old = await sealLabel("old", dek, "ACC", "OLDKID", 1);
    const current = { kid: "NEWKID", kgen: 1 };
    expect(await openLabel({ ...old, kid: "NEWKID" }, dek, "ACC", current)).toBe("Unknown device");
    const bumped = { kid: "OLDKID", kgen: 2 };
    expect(await openLabel({ ...old, kgen: 2 }, dek, "ACC", bumped)).toBe("Unknown device");
  });

  test("a label sealed under the literal AAD opens", async () => {
    const dek = await newDek();
    const additionalData = new Uint8Array([...utf8("prune/v1/label\0A\0K\0"), 0, 0, 0, 2]);
    const params = { name: "AES-GCM", iv: ZERO_NONCE, additionalData };
    const ct = new Uint8Array(await crypto.subtle.encrypt(params, dek, utf8("x")));
    const l = { kid: "K", kgen: 2, n: b64u(ZERO_NONCE), ct: b64u(ct) };
    expect(await openLabel(l, dek, "A", { kid: "K", kgen: 2 })).toBe("x");
  });
});

describe("device: prune/v1/device 0 accountId 0 kid 0 uint32be(kgen)", () => {
  test("a DEK wrapped under the literal AAD unlocks", async () => {
    const dek = await newDek();
    const deviceKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "wrapKey",
      "unwrapKey",
    ]);
    const additionalData = new Uint8Array([...utf8("prune/v1/device\0A\0K\0"), 0, 0, 0, 3]);
    const params = { name: "AES-GCM", iv: ZERO_NONCE, additionalData };
    const ct = new Uint8Array(await crypto.subtle.wrapKey("raw", dek, deviceKey, params));
    const store = memoryDeviceStore();
    await store.save({ accountId: "A", kid: "K", kgen: 3, deviceKey, n: ZERO_NONCE, ct });
    expect(await unlockDek(store, "A")).not.toBeNull();
  });
});

describe("board: prune/v1/board 0 accountId 0 uint64be(ver) 0 kid 0 uint32be(kgen)", () => {
  // ver 5 and kgen 2 differ, so swapping them at a call site changes the AAD.
  // prettier-ignore
  const additionalData = new Uint8Array([
    ...utf8(`prune/v1/board\0${ACCOUNT}\0`),
    0, 0, 0, 0, 0, 0, 0, 5, 0, // uint64be(5), separator
    ...utf8(`${KID}\0`),
    0, 0, 0, 2, // uint32be(2)
  ]);

  test("openBoard opens an envelope sealed under the literal AAD", async () => {
    const dek = await newDek();
    const params = { name: "AES-GCM", iv: ZERO_NONCE, additionalData };
    const ct = await crypto.subtle.encrypt(params, dek, padPlain(utf8('{"board":1}')));
    const env = {
      v: 1,
      kid: KID,
      kgen: 2,
      ver: 5,
      n: b64u(ZERO_NONCE),
      ct: b64u(new Uint8Array(ct)),
    } as const;
    expect(await openBoard(env, dek, ACCOUNT)).toEqual({ board: 1 });
  });

  test("sealBoard seals under the literal AAD", async () => {
    const dek = await newDek();
    const doc = toDoc(boardOf([]));
    const env = await sealBoard({ doc, dek, accountId: ACCOUNT, ver: 5, kid: KID, kgen: 2 });
    const params = { name: "AES-GCM", iv: unb64u(env.n), additionalData };
    const plain = await crypto.subtle.decrypt(params, dek, unb64u(env.ct));
    expect(plain.byteLength).toBe(4096);
  });
});
