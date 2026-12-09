import { describe, expect, test } from "vitest";
import { noticeDue } from "./notice";

describe("noticeDue", () => {
  const changedOn = "2026-12-09";
  test.each([
    ["sync off, never seen", null, false, false],
    ["sync off, seen older", "2026-01-01", false, false],
    ["sync on, never seen", null, true, true],
    ["sync on, seen the same day", "2026-12-09", true, false],
    ["sync on, seen older", "2026-12-08", true, true],
    ["sync on, seen newer", "2026-12-10", true, false],
  ] as const)("%s", (_name, seen, syncOn, want) => {
    expect(noticeDue({ changedOn, seen, syncOn })).toBe(want);
  });

  test.each(["yesterday", "2030-01-01junk", "junk2030-01-01", "2030-01-01\n"])(
    "an unreadable stored date (%j) counts as never seen",
    (seen) => {
      expect(noticeDue({ changedOn, seen, syncOn: true })).toBe(true);
    },
  );
});
