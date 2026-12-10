import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dueChip, nextDueDate } from "../board/lib/due";
import { DEFAULT_PREFS, toDoc } from "../board/lib/model";
import { KEYS } from "../board/lib/kv";
import { boardOf, makeTask } from "../board/lib/test-fixtures";
import { localDate, nextLocalMidnight } from "../board/lib/time";
import { useBoardStore } from "../board/stores/board";
import { bootSync } from "./boot";
import { clock } from "./clock";

// A due date is the date on this device's wall clock. Production boots the board store with the
// sync-corrected clock and no `deviceNow`: "today" must still come from the device.
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
      key: (i: number) => [...mem.keys()][i] ?? null,
      get length() {
        return mem.size;
      },
    },
  });
});
afterEach(() => {
  clock.learn(new Date(Date.now()).toUTCString()); // back to no offset
  vi.unstubAllGlobals();
});

test("with the sync clock a day away, today, the chip and the reminder follow the device clock", () => {
  // The module's clock reads the real Date.now, so this test runs on the real clock.
  const now = Date.now();
  const today = localDate(now);
  const tomorrow = nextDueDate(today)!;
  const a = makeTask({ title: "due on the device's today", due: today });
  const b = makeTask({ title: "due on the sync clock's today", due: tomorrow });
  mem.set(KEYS.board, JSON.stringify(toDoc(boardOf([a, b]))));
  mem.set(KEYS.prefs, JSON.stringify(DEFAULT_PREFS));
  // The server disagrees by under a day, in the direction that lands on another local date.
  const toMidnight = nextLocalMidnight(now) - now;
  const offset =
    toMidnight < 12 * 3_600_000 ? toMidnight + 60_000 : toMidnight - 24 * 3_600_000 - 60_000;
  clock.learn(new Date(now + offset).toUTCString());
  expect(Math.abs(clock.offsetMs() - offset)).toBeLessThan(2000);
  expect(localDate(clock.now())).not.toBe(today);

  setActivePinia(createPinia());
  const stop = bootSync();
  const s = useBoardStore();
  expect(s.today).toBe(today);
  expect(dueChip(a, s.today)?.kind).toBe("today");
  expect(dueChip(b, s.today)?.kind).toBe("tomorrow");
  const stopClock = s.startDayClock();
  expect(s.dueNotice).toBe("1 task due today");
  stopClock();
  stop();
});

test("the board store stamps with the sync-corrected clock", () => {
  const now = Date.now();
  clock.learn(new Date(now + 3 * 3_600_000).toUTCString());
  expect(clock.offsetMs()).toBeGreaterThan(2.9 * 3_600_000);
  setActivePinia(createPinia());
  const stop = bootSync();
  const s = useBoardStore();
  s.addTask("stamped", null);
  const created = Date.parse([...s.board.tasks.values()][0]!.createdAt);
  // About three hours ahead of the device clock, not the device clock itself.
  expect(created - now).toBeGreaterThan(2.9 * 3_600_000);
  stop();
});
