/**
 * The device clock corrected by the sync server's `Date` header (spec 8.3). Small offsets are
 * ignored (the header has one-second resolution and includes latency); an offset beyond a day
 * is never applied, so the board is never stamped in the future or the past by a wrong clock.
 */
export interface Clock {
  now(): number;
  offsetMs(): number;
  /** The last header put the device more than a day away from the server. */
  disagrees(): boolean;
  learn(dateHeader: string | null): void;
  /** Called at most once per page load, when the offset first exceeds 10 minutes. */
  setNotifier(cb: () => void): void;
}

const IGNORE_BELOW_MS = 30_000;
const NOTICE_ABOVE_MS = 10 * 60_000;
const NEVER_APPLY_ABOVE_MS = 24 * 60 * 60_000;

export function createClock(real: () => number = Date.now): Clock {
  let offset = 0;
  let disagree = false;
  let notifier: (() => void) | null = null;
  let notified = false;

  return {
    now: () => real() + offset,
    offsetMs: () => offset,
    disagrees: () => disagree,
    setNotifier(cb) {
      notifier = cb;
    },
    learn(dateHeader) {
      if (dateHeader === null) return;
      const server = Date.parse(dateHeader);
      if (Number.isNaN(server)) return;
      const diff = server - real();
      const size = Math.abs(diff);
      disagree = size > NEVER_APPLY_ABOVE_MS;
      offset = disagree || size < IGNORE_BELOW_MS ? 0 : diff;
      if (!disagree && size > NOTICE_ABOVE_MS && !notified) {
        notified = true;
        notifier?.();
      }
    },
  };
}

export const clock: Clock = createClock();
