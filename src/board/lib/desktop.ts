/**
 * The browser's desktop notifications, feature-detected and wrapped: a missing constructor,
 * a constructor that throws (Android Chrome defines `Notification` and refuses `new`) and a
 * permission that cannot be read are all "no desktop notification", never an exception.
 */

export type DesktopPermission = "granted" | "denied" | "default" | "unsupported";

export interface DesktopApi {
  permission(): DesktopPermission;
  /** Accepts both the promise and the legacy callback form of `requestPermission`. */
  request(): Promise<DesktopPermission>;
  /** False when the browser would not build the notification. */
  show(text: string, tag: string): boolean;
}

interface NotificationLike {
  new (title: string, options?: { tag?: string }): { onclick: unknown; close(): void };
  permission?: unknown;
  requestPermission?: (cb?: (p: unknown) => void) => unknown;
}

const known = (p: unknown): p is "granted" | "denied" | "default" =>
  p === "granted" || p === "denied" || p === "default";

export function browserDesktop(g: { Notification?: unknown } = globalThis): DesktopApi {
  const ctor = typeof g.Notification === "function" ? (g.Notification as NotificationLike) : null;

  function permission(): DesktopPermission {
    if (!ctor) return "unsupported";
    try {
      return known(ctor.permission) ? ctor.permission : "default";
    } catch {
      return "unsupported";
    }
  }

  return {
    permission,
    request() {
      if (!ctor || typeof ctor.requestPermission !== "function") {
        return Promise.resolve(permission());
      }
      const ask = ctor.requestPermission.bind(ctor);
      return new Promise<DesktopPermission>((resolve) => {
        const answer = (p: unknown) => resolve(known(p) ? p : permission());
        try {
          const r = ask(answer);
          if (r && typeof (r as Promise<unknown>).then === "function") {
            (r as Promise<unknown>).then(answer, () => resolve(permission()));
          }
        } catch {
          resolve(permission());
        }
      });
    },
    show(text, tag) {
      if (!ctor) return false;
      try {
        const n = new ctor(text, { tag });
        n.onclick = () => {
          try {
            globalThis.focus();
            n.close();
          } catch {
            // nothing to focus or close
          }
        };
        return true;
      } catch {
        return false;
      }
    },
  };
}
