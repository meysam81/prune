// Test-only: ports, devices and kits for the engine's tests. Never import from app code.
import { KEYS, type KV } from "../../board/lib/kv";
import { mergeSyncInto } from "../../board/lib/merge-sync";
import { INBOX_ID, newBoard, toBoard, toDoc } from "../../board/lib/model";
import { addTask } from "../../board/lib/ops";
import { commit, type Change } from "../../board/lib/storage";
import { parseBoardDoc } from "../../board/lib/schema";
import { memoryKV } from "../../board/lib/test-fixtures";
import { createClock, type Clock } from "../clock";
import type { Bytes } from "../crypto/bytes";
import { signSeedOf } from "../crypto/keys";
import { seq } from "../crypto/test-helpers";
import { memoryStore } from "../store/memory";
import type { SyncStore } from "../store/types";
import { memoryFlowLock, type FlowLock } from "./lock";
import type { BoardPort, MergeOutcome } from "./types";

/** A board over `kv` on the real `commit()`; two ports on one KV are two tabs of one browser. */
export function memoryPort(kv: KV, now: () => number): BoardPort & { add(title: string): void } {
  const listeners = new Set<() => void>();
  const stored = () => {
    const text = kv.get(KEYS.board);
    const doc = text === null ? null : parseBoardDoc(JSON.parse(text));
    return { text, board: doc ? toBoard(doc) : newBoard() };
  };
  const run = (change: Change) => {
    const { text, board } = stored();
    return commit(kv, { board, raw: text }, change, now());
  };
  return {
    doc: () => toDoc(stored().board),
    writable: () => true,
    onChange(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    mergeRemote(remote): MergeOutcome {
      let changed = false;
      const r = run((d) => void (changed = mergeSyncInto(d, remote)));
      if (!r.ok) return { kind: "failed", reason: r.reason };
      if (changed) for (const cb of listeners) cb();
      return { kind: changed ? "changed" : "unchanged" };
    },
    add(title) {
      const id = crypto.randomUUID();
      const r = run((d, at) => addTask(d, { id, projectId: INBOX_ID, title, priority: null }, at));
      if (!r.ok) throw new Error(`memoryPort.add: ${r.reason}`);
      for (const cb of listeners) cb();
    },
  };
}

export interface Device {
  store: SyncStore;
  kv: ReturnType<typeof memoryKV>;
  port: ReturnType<typeof memoryPort>;
  clock: Clock;
  lock: FlowLock;
}

/** A browser profile; pass an earlier device to get another tab of it (shared store, kv, lock). */
export function newDevice(shared?: Device, real: () => number = Date.now): Device {
  const clock = createClock(real);
  const kv = shared?.kv ?? memoryKV();
  return {
    store: shared?.store ?? memoryStore(),
    kv,
    lock: shared?.lock ?? memoryFlowLock(),
    clock,
    port: memoryPort(kv, clock.now),
  };
}

/** A kit secret whose signing seed does not start with a zero byte (about 1 in 256 do). */
export async function testSecret(n: number): Promise<Bytes> {
  const secret = seq(16, n);
  if ((await signSeedOf(secret))[0] === 0)
    throw new Error(`test kit ${n} derives an unusable seed`);
  return secret;
}
