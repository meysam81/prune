// AES-GCM fails open on a repeated nonce: every seal path draws a fresh 12-byte one.
import { describe, test, expect } from "vitest";
import { toDoc } from "../../board/lib/model";
import { boardOf } from "../../board/lib/test-fixtures";
import { unb64u } from "./bytes";
import { makeKek, newDek } from "./keys";
import { wrapDek } from "./wrapper";
import { sealLabel } from "./label";
import { lockDek, memoryDeviceStore } from "./device";
import { sealBoard } from "./envelope";

const ACCOUNT = "0J8K4Z7XQ2M3R";
const KID = "Y1VMKYAGF4BYJE1J8N8V8HNX9W";
const ID = "000G40R40M30E209185GR38E1W";

function expectFresh(a: Uint8Array, b: Uint8Array): void {
  expect(a).toHaveLength(12);
  expect(b).toHaveLength(12);
  expect(a).not.toEqual(b);
}

describe("two seals of the same input use different nonces", () => {
  test("wrapDek", async () => {
    const kek = await makeKek(crypto.getRandomValues(new Uint8Array(32)));
    const p = {
      dek: await newDek(),
      kek,
      kind: "recovery",
      id: ID,
      accountId: ACCOUNT,
      kid: KID,
      kgen: 1,
    } as const;
    const [a, b] = [await wrapDek(p), await wrapDek(p)];
    expectFresh(unb64u(a.n), unb64u(b.n));
  });

  test("sealLabel", async () => {
    const dek = await newDek();
    const [a, b] = [
      await sealLabel("Firefox on Linux", dek, ACCOUNT, KID, 1),
      await sealLabel("Firefox on Linux", dek, ACCOUNT, KID, 1),
    ];
    expectFresh(unb64u(a.n), unb64u(b.n));
  });

  test("lockDek", async () => {
    const store = memoryDeviceStore();
    const p = { dek: await newDek(), accountId: ACCOUNT, kid: KID, kgen: 1 };
    await lockDek(store, p);
    const a = (await store.load())!.n;
    await lockDek(store, p);
    expectFresh(a, (await store.load())!.n);
  });

  test("sealBoard", async () => {
    const p = {
      doc: toDoc(boardOf([])),
      dek: await newDek(),
      accountId: ACCOUNT,
      ver: 1,
      kid: KID,
      kgen: 1,
    };
    const [a, b] = [await sealBoard(p), await sealBoard(p)];
    expectFresh(unb64u(a.n), unb64u(b.n));
  });
});
