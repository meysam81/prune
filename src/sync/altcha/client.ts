// Starts an ALTCHA solve at once, in a worker. There is no main-thread fallback: a worker
// that cannot start is a failed solve, because a solve on the main thread would freeze the
// tab. The client never judges expiry: the server is the only judge, a skewed device clock
// must not reject fresh challenges. One automatic attempt; `renew()` is the single retry.
import { AltchaError, altchaErrorFrom, type AltchaChallenge } from "./solve";

export interface AltchaJob {
  /** Rejects `AltchaError`; `reason` tells the dialog what to say. `fetch` carries the original error as `cause`. */
  result(): Promise<string>;
  /**
   * After the server answered `400 altcha`: fetch, solve and resolve a new payload, with
   * no retry. After `cancel()` it rejects `AltchaError("cancelled")` without fetching.
   */
  renew(): Promise<string>;
  cancel(): void;
}

interface Deps {
  makeWorker?: () => Worker | null;
}

/** The solver's own deadline is 60 s; this terminates a worker that never answers at all. */
export const WORKER_BACKSTOP_MS = 70_000;

function defaultWorker(): Worker | null {
  try {
    return new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
}

type WorkerMessage = { type: string; payload?: string; message?: string };

function solveInWorker(worker: Worker, challenge: AltchaChallenge, signal: AbortSignal) {
  return new Promise<string | null>((resolve, reject) => {
    const finish = () => {
      clearTimeout(backstop);
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      worker.postMessage({ type: "cancel" });
      finish();
      resolve(null);
    };
    const fail = (reason: AltchaError) => {
      finish();
      reject(reason);
    };
    const backstop = setTimeout(() => fail(new AltchaError("worker")), WORKER_BACKSTOP_MS);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      if (e.data.type === "done" && typeof e.data.payload === "string") {
        finish();
        resolve(e.data.payload);
      } else {
        fail(altchaErrorFrom(e.data.message));
      }
    };
    const onFail = () => fail(new AltchaError("worker"));
    worker.onerror = onFail;
    worker.onmessageerror = onFail;
    worker.postMessage({ type: "solve", challenge });
  });
}

export function startAltcha(
  fetchChallenge: () => Promise<AltchaChallenge>,
  deps: Deps = {},
): AltchaJob {
  const makeWorker = deps.makeWorker ?? defaultWorker;
  const abort = new AbortController();

  async function solveOnce(): Promise<string> {
    if (abort.signal.aborted) throw new AltchaError("cancelled");
    let challenge: AltchaChallenge;
    try {
      challenge = await fetchChallenge();
    } catch (cause) {
      if (abort.signal.aborted) throw new AltchaError("cancelled");
      throw new AltchaError("fetch", { cause });
    }
    if (abort.signal.aborted) throw new AltchaError("cancelled");
    const worker = makeWorker();
    if (!worker) throw new AltchaError("worker");
    const payload = await solveInWorker(worker, challenge, abort.signal);
    if (payload === null) throw new AltchaError("cancelled");
    return payload;
  }

  const first = solveOnce();
  first.catch(() => {});

  return {
    result: () => first,
    renew: () => solveOnce(),
    cancel: () => abort.abort(),
  };
}
