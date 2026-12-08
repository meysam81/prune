// Module worker: solves one ALTCHA challenge off the main thread.
import { AltchaError, solveAltcha, type AltchaChallenge } from "./solve";

type In = { type: "solve"; challenge: AltchaChallenge } | { type: "cancel" };
type Out = { type: "done"; payload: string } | { type: "error"; message: string };

const post = (m: Out) => self.postMessage(m);
let controller: AbortController | null = null;

self.onmessage = (e: MessageEvent<In>) => {
  const msg = e.data;
  if (msg.type === "cancel") {
    controller?.abort();
    return;
  }
  controller = new AbortController();
  solveAltcha(msg.challenge, { signal: controller.signal }).then(
    (payload) => {
      if (payload !== null) post({ type: "done", payload });
    },
    (err: unknown) =>
      post({ type: "error", message: err instanceof AltchaError ? err.reason : "worker" }),
  );
};
