// Starts an ALTCHA solve at once (worker first, main thread when the worker is
// unavailable). The client never judges expiry: the server is the only judge, a
// skewed device clock must not reject fresh challenges.
import { solveAltcha, type AltchaChallenge } from "./solve";

export interface AltchaJob {
  result(): Promise<string>;
  /**
   * After the server answered `400 altcha`: fetch, solve and resolve a new payload, with
   * no retry. After `cancel()` it rejects `Error("altcha")`; callers never renew a
   * cancelled job.
   */
  renew(): Promise<string>;
  cancel(): void;
}

interface Deps {
  makeWorker?: () => Worker | null;
}

function defaultWorker(): Worker | null {
  try {
    return new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
}

function solveInWorker(worker: Worker, challenge: AltchaChallenge, signal: AbortSignal) {
  return new Promise<string | null>((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      worker.postMessage({ type: "cancel" });
      finish();
      resolve(null);
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    worker.onmessage = (e: MessageEvent<{ type: string; payload?: string; message?: string }>) => {
      finish();
      if (e.data.type === "done" && typeof e.data.payload === "string") resolve(e.data.payload);
      else reject(new Error(e.data.message ?? "altcha"));
    };
    const onFail = () => {
      finish();
      reject(new Error("worker"));
    };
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
    const challenge = await fetchChallenge();
    let payload: string | null = null;
    const worker = makeWorker();
    if (worker) {
      try {
        payload = await solveInWorker(worker, challenge, abort.signal);
      } catch {
        // The worker failed (stale chunk, blocked): same solver on the main thread.
        payload = await solveAltcha(challenge, { signal: abort.signal });
      }
    } else {
      payload = await solveAltcha(challenge, { signal: abort.signal });
    }
    if (payload === null) throw new Error("altcha");
    return payload;
  }

  async function attempt(): Promise<string> {
    try {
      return await solveOnce();
    } catch {
      if (abort.signal.aborted) throw new Error("altcha");
      try {
        return await solveOnce();
      } catch {
        throw new Error("altcha");
      }
    }
  }

  const first = attempt();
  first.catch(() => {});

  return {
    result: () => first,
    renew: () => solveOnce().catch(() => Promise.reject(new Error("altcha"))),
    cancel: () => abort.abort(),
  };
}
