import { describe, expect, test, vi } from "vitest";
import { browserDesktop } from "./desktop";

class Fake {
  static permission = "default";
  static made: { text: string; tag?: string; onclick: unknown; close: () => void }[] = [];
  onclick: unknown = null;
  close = vi.fn();
  constructor(
    public text: string,
    o?: { tag?: string },
  ) {
    Object.assign(this, { tag: o?.tag });
    Fake.made.push(this as never);
  }
}

describe("browserDesktop", () => {
  test("no Notification global: unsupported, and nothing throws", () => {
    const d = browserDesktop({});
    expect(d.permission()).toBe("unsupported");
    expect(d.show("x", "t")).toBe(false);
  });

  test("a constructor that throws (Android) makes show false, not an exception", () => {
    class Android {
      static permission = "granted";
      constructor() {
        throw new TypeError("Illegal constructor");
      }
    }
    const d = browserDesktop({ Notification: Android });
    expect(d.permission()).toBe("granted");
    expect(d.show("x", "t")).toBe(false);
  });

  test("a working constructor gets the tag, and a click focuses the window and closes it", () => {
    Fake.made = [];
    const focus = vi.fn();
    vi.stubGlobal("focus", focus);
    const d = browserDesktop({ Notification: Fake });
    expect(d.show("2 tasks due today", "prune-due-2026-12-15")).toBe(true);
    const n = Fake.made[0]!;
    expect(n).toMatchObject({ text: "2 tasks due today", tag: "prune-due-2026-12-15" });
    (n.onclick as () => void)();
    expect(focus).toHaveBeenCalledOnce();
    expect(n.close).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  test("request resolves for a promise-returning and for a callback-only requestPermission", async () => {
    class P extends Fake {
      static requestPermission = () => Promise.resolve("granted");
    }
    class C extends Fake {
      static requestPermission = (cb: (p: string) => void) => void cb("denied");
    }
    class Throws extends Fake {
      static permission = "default";
      static requestPermission = () => {
        throw new Error("no");
      };
    }
    expect(await browserDesktop({ Notification: P }).request()).toBe("granted");
    expect(await browserDesktop({ Notification: C }).request()).toBe("denied");
    expect(await browserDesktop({ Notification: Throws }).request()).toBe("default");
  });
});
