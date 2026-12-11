/** One flow at a time across the tabs of a browser (spec 8.1 step 5). */
export interface FlowLock {
  /** Queues behind a running flow. */
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** Does nothing when a flow holds the lock. */
  tryRun<T>(fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }>;
}

const LOCK_NAME = "prune-sync-flow";

export function browserFlowLock(): FlowLock {
  return {
    run: (fn) => navigator.locks.request(LOCK_NAME, fn),
    async tryRun(fn) {
      let ran = false;
      const value = await navigator.locks.request(
        LOCK_NAME,
        { ifAvailable: true },
        async (lock) => {
          if (lock === null) return undefined;
          ran = true;
          return fn();
        },
      );
      return ran ? { ran: true, value: value as Awaited<ReturnType<typeof fn>> } : { ran: false };
    },
  };
}

/** A lock for tests and for one process on its own (prune-mcp); engines that share one object stand for tabs. */
export function memoryFlowLock(): FlowLock {
  let tail: Promise<unknown> = Promise.resolve();
  let busy = 0; // flows running or queued
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    busy++;
    const next = tail.then(fn).finally(() => void busy--);
    tail = next.catch(() => undefined);
    return next;
  };
  return {
    run: enqueue,
    async tryRun(fn) {
      if (busy > 0) return { ran: false };
      return { ran: true, value: await enqueue(fn) };
    },
  };
}
