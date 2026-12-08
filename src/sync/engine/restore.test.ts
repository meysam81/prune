import { describe, expect, test } from "vitest";
import { ApiError } from "../../lib/api";
import type { BoardDoc } from "../../board/lib/model";
import { createFakeServer, type FakeServer } from "./fake-api";
import { openRemote } from "./open";
import { attach, rig, type Rig } from "./rig";
import { newDevice, seedDevice, testSecret, type Device } from "./test-support";
import type { Envelope } from "../crypto/envelope";

const titles = (d: BoardDoc) => d.tasks.map((t) => t.title).sort();

// tiny seeded rng
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

async function serverTitles(server: FakeServer, r: Rig) {
  const out = await openRemote(server.board(r.keys.boardId), r.keys);
  if (!out.ok) throw new Error("unreadable");
  return titles(out.doc);
}

/**
 * Three devices, crashes before and after requests, lost PUT responses, failed requests and
 * server restores (the server goes back to an older board). Every device must end with every
 * task. Seeds 66 and 117 are the ones a `304` on a reused version number used to diverge on;
 * the other 30 keep the run short.
 */
const SEEDS = [66, 117, ...Array.from({ length: 30 }, (_, i) => i + 1)];
describe("devices converge across crashes, lost responses and server restores", () => {
  for (const seed of SEEDS) {
    test(`seed ${seed}`, async () => {
      const rand = rng(seed);
      const server = createFakeServer();
      const first = await rig({ server });
      const devs: Device[] = [first.dev];
      const flags = devs.map(() => ({ lose: false, crash: false }));
      let rigs: Rig[] = [];
      const mk = (dev: Device, i: number) =>
        attach(dev, server, first.keys, {
          before: (m) => {
            if (flags[i]!.crash && rand() < 0.3 && m !== "GET") {
              flags[i]!.crash = false;
              throw new Error("crash-before");
            }
          },
          after: (m) => {
            if (flags[i]!.lose && m === "PUT" && rand() < 0.5) {
              flags[i]!.lose = false;
              throw new ApiError(0, "network");
            }
            if (flags[i]!.crash && rand() < 0.3 && m !== "GET") {
              flags[i]!.crash = false;
              throw new Error("crash-after");
            }
          },
        });
      rigs.push(first);
      for (let i = 1; i < 3; i++) {
        const d = newDevice();
        await seedDevice(d, server, await testSecret(0), { create: false });
        devs.push(d);
        flags.push({ lose: false, crash: false });
        rigs.push(mk(d, i));
      }
      rigs[0] = mk(first.dev, 0) as Rig;
      rigs = rigs.map((_r, i) => ({ ...mk(devs[i]!, i), keys: first.keys }) as Rig);
      const added: string[] = [];
      const history: Envelope[] = [];
      const snap = () => {
        const e = server.board(first.keys.boardId);
        if (e) history.push(structuredClone(e));
      };
      let n = 0;
      const trace: string[] = [];
      for (let step = 0; step < 40; step++) {
        const i = Math.floor(rand() * 3);
        const r = rigs[i]!;
        const x = rand();
        trace.push(`${i}:${x.toFixed(2)}`);
        if (x < 0.35) {
          const t = `t${n++}`;
          r.dev.port.add(t);
          added.push(t);
        } else if (x < 0.8) {
          if (rand() < 0.3) flags[i]!.lose = true;
          if (rand() < 0.2) flags[i]!.crash = true;
          if (rand() < 0.15)
            server.failNext(
              1,
              (["network", "html", "unavailable"] as const)[Math.floor(rand() * 3)]!,
            );
          if (rand() < 0.1 && history.length > 0)
            server.rollback(first.keys.boardId, history[Math.floor(rand() * history.length)]!);
          await r.engine.syncNow();
          snap();
        } else {
          // process death: new engine over same store, kv
          rigs[i] = { ...mk(devs[i]!, i), keys: first.keys } as Rig;
        }
      }
      flags.forEach((f) => ((f.lose = false), (f.crash = false)));
      // Every tab is opened again (`start()`), then syncs a few more rounds. A tab that stays
      // open across a server restore can keep a 304 until then (see the PR's "Known limits").
      for (let round = 0; round < 4; round++) {
        for (const r of rigs) await (round === 0 ? r.engine.start() : r.engine.syncNow());
      }
      const want = [...added].sort();
      for (const [i, r] of rigs.entries()) {
        expect(titles(r.dev.port.doc()), `dev ${i}`).toEqual(want);
      }
      expect(await serverTitles(server, first)).toEqual(want);
    });
  }
});
