import type { KV } from "../../src/board/lib/kv";
import { canonicalDoc, mergeSync, mergeSyncInto } from "../../src/board/lib/merge-sync";
import { newBoard, toDoc, type Board } from "../../src/board/lib/model";
import { parseBoardDoc } from "../../src/board/lib/schema";
import type { RequestFn } from "../../src/lib/api";
import { createClock } from "../../src/sync/clock";
import { utf8, type Bytes } from "../../src/sync/crypto/bytes";
import { padPlain, TooLargeError } from "../../src/sync/crypto/envelope";
import { createEngine, type BoardPort, type SyncStatus } from "../../src/sync/engine/engine";
import { memoryFlowLock } from "../../src/sync/engine/lock";
import { createBoardTransport } from "../../src/sync/engine/transport";
import { readMarker } from "../../src/sync/marker";
import { memoryStore } from "../../src/sync/store/memory";
import { ToolError, type Code, type HeldReason } from "./messages";

/**
 * `raced`: the sync merged in another device's change made at the same moment, so the board
 * is not what this call wrote; the other change may have replaced this one.
 */
export type Sync = { sync: "saved"; raced: boolean } | { sync: "held"; reason: HeldReason };

export interface Device {
  /** Joins if needed, pulls, then reads. Rejects with `ToolError`. */
  read<T>(fn: (board: Board, now: number) => T): Promise<T>;
  /**
   * Joins if needed, pulls, applies `change` to a copy, lets it through the gate, commits and
   * pushes. `change` returns what the caller reports, built from the copy. Rejects with
   * `ToolError` only while nothing has changed; after the commit it always resolves, saved or
   * held. A call whose `signal` is aborted before its change is applied is dropped (`fault`).
   */
  write<T>(
    change: (draft: Board, now: number) => T,
    signal?: AbortSignal,
  ): Promise<{ value: T; sync: Sync }>;
  /** One last push when something is held (at most `graceMs`), then stops the engine. */
  close(graceMs?: number): Promise<void>;
}

/** What every tool answers when the configuration is unusable. */
export function brokenDevice(code: Code): Device {
  const refuse = () => Promise.reject(new ToolError(code));
  return { read: refuse, write: refuse, close: () => Promise.resolve() };
}

export interface DeviceDeps {
  /** The kit's 16 bytes. Zeroed here once the join succeeds. */
  secret: Bytes;
  request: RequestFn;
  /** One line for stderr. Never given board content, a board id or the kit. */
  log(line: string): void;
  now?: () => number;
  timers?: { set: typeof setTimeout; clear: typeof clearTimeout };
}

function mapKV(): KV {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

function codeOfStatus(s: SyncStatus): Code {
  if (s.kind === "offline") return "offline";
  if (s.kind === "syncing") return "busy";
  if (s.kind !== "paused") return "fault";
  switch (s.reason) {
    case "gone":
    case "replaced":
      return "gone";
    case "update":
    case "integrity":
    case "unreadable":
    case "clock":
      return s.reason;
    case "too-large":
      return "tooLarge";
    default:
      return "fault";
  }
}

function heldReasonOf(s: SyncStatus): HeldReason {
  const code = codeOfStatus(s);
  return code === "offline" || code === "busy" || code === "tooLarge" || code === "clock"
    ? code
    : "error";
}

export function createDevice(deps: DeviceDeps): Device {
  let board: Board = newBoard();
  let boardId: string | null = null;
  const kv = mapKV();
  const store = memoryStore();
  const clock = createClock(deps.now);

  const port: BoardPort = {
    doc: () => structuredClone(toDoc(board)),
    mergeRemote(remote) {
      const local = toDoc(board);
      if (canonicalDoc(mergeSync(local, remote)) === canonicalDoc(local)) {
        return { kind: "unchanged" };
      }
      return { kind: mergeSyncInto(board, remote) ? "changed" : "unchanged" };
    },
    // The device drives every sync itself: no debounced push.
    onChange: () => () => undefined,
    writable: () => true,
  };

  const engine = createEngine({
    store,
    kv,
    clock,
    port,
    lock: memoryFlowLock(),
    transport: (keys) => createBoardTransport({ request: deps.request, clock, keys }),
    altcha: () => {
      throw new Error("prune-mcp never creates a board");
    },
    notify: (n) => deps.log(`sync notice: ${n.kind}`),
    // No background poll: every tool call pulls.
    isVisible: () => false,
    ...(deps.timers ? { timers: deps.timers } : {}),
  });
  engine.subscribe((s) =>
    deps.log(`sync: ${s.kind}${s.kind === "paused" ? ` (${s.reason})` : ""}`),
  );

  // One call at a time: a second call must not apply its change before the first has read
  // the sync state, or the first would report "held" for a write that was saved.
  let tail: Promise<unknown> = Promise.resolve();
  function queued<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(fn);
    tail = next.catch(() => undefined);
    return next;
  }

  async function join(): Promise<void> {
    if (boardId !== null) return;
    const r = await engine.joinWithKit(deps.secret);
    switch (r.kind) {
      case "joined":
      case "same":
        boardId = readMarker(kv)!.boardId;
        deps.secret.fill(0);
        return;
      case "notFound":
        throw new ToolError("noBoard");
      case "offline":
        throw new ToolError("offline");
      case "problem":
        throw new ToolError(r.reason);
      default:
        throw new ToolError("fault");
    }
  }

  async function pull(): Promise<void> {
    await engine.syncNow();
    const s = engine.status();
    if (s.kind !== "synced") throw new ToolError(codeOfStatus(s));
  }

  /** The engine's own test for "nothing left to push". */
  async function upToDate(): Promise<boolean> {
    const last = (await store.loadState(boardId!))?.lastServerDoc;
    return !!last && canonicalDoc(mergeSync(toDoc(board), last)) === canonicalDoc(last);
  }

  return {
    read: (fn) =>
      queued(async () => {
        await join();
        await pull();
        return fn(board, clock.now());
      }),

    write: (change, signal) =>
      queued(async () => {
        await join();
        await pull();
        if (clock.disagrees()) throw new ToolError("clock");
        // From here to the commit there is no await: no merge can interleave, and a call
        // cancelled from here on still gets its change.
        if (signal?.aborted) {
          deps.log("a cancelled call was dropped before its change");
          throw new ToolError("fault");
        }
        const draft = structuredClone(board);
        const value = change(draft, clock.now());
        const doc = toDoc(draft);
        if (parseBoardDoc(doc) === null) {
          deps.log("gate: a change produced a board the schema rejects");
          throw new ToolError("fault");
        }
        try {
          padPlain(utf8(JSON.stringify(doc)));
        } catch (err) {
          if (err instanceof TooLargeError) throw new ToolError("tooLarge");
          throw err;
        }
        board = draft;
        // Committed. Nothing below may reject: an error would claim nothing changed.
        let saved = false;
        let raced = false;
        try {
          // Taken before the sync: its merge changes `board` in place.
          const wrote = canonicalDoc(toDoc(board));
          await engine.syncNow();
          saved = await upToDate();
          raced = saved && canonicalDoc(toDoc(board)) !== wrote;
        } catch {
          deps.log("sync after a write threw");
        }
        return {
          value,
          sync: saved
            ? { sync: "saved", raced }
            : { sync: "held", reason: heldReasonOf(engine.status()) },
        };
      }),

    close: (graceMs = 5_000) =>
      queued(async () => {
        try {
          if (boardId !== null && !(await upToDate())) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const grace = new Promise<void>((done) => (timer = setTimeout(done, graceMs)));
            await Promise.race([engine.syncNow(), grace]);
            clearTimeout(timer);
          }
        } catch {
          deps.log("the last sync threw");
        }
        engine.stop();
      }),
  };
}
