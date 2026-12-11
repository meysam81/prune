import { expect, test } from "vitest";
import { landing } from "./copy";

const text = (sync: boolean): string => JSON.stringify(landing(sync));

test("both builds ask the same seven questions in the same order", () => {
  const on = landing(true).faq.items.map((f) => f.q);
  const off = landing(false).faq.items.map((f) => f.q);
  expect(on).toHaveLength(7);
  expect(off).toEqual(on);
});

test("without sync the page promises no sync", () => {
  for (const word of ["sync", "Sync", "Recovery Kit", "end-to-end", "server"])
    expect(text(false), word).not.toContain(word);
  expect(landing(false).privacy.facts.map((f) => f.title)).toEqual([
    "It stays in your browser",
    "No account to break into",
    "Take it with you",
  ]);
  expect(landing(false).privacy.picture).toBeNull();
});

test("with sync the page says what the code does, and no more", () => {
  const on = text(true);
  expect(on).toContain("Your tasks stay in your browser unless you turn on encrypted sync.");
  expect(on).toContain(
    "Sync is end-to-end encrypted. The server keeps your board and cannot read it.",
  );
  // Record-level: the same task edited on two devices keeps only the newer edit (merge.ts).
  expect(on).toContain("Change the same task on both and the newer edit wins.");
  expect(landing(true).privacy.facts).toHaveLength(4);
  expect(landing(true).privacy.picture).not.toBeNull();
});

test("neither build claims what prune does not do", () => {
  // No service worker; the official build counts visits; reminders need the board open.
  for (const sync of [true, false])
    for (const word of ["offline", "analytics", "daily reminder", "Nobody else"])
      expect(text(sync), word).not.toContain(word);
});

test("the title and description fit a search result", () => {
  for (const sync of [true, false]) {
    const { title, description } = landing(sync);
    expect(title).toBe("Free personal kanban board, no sign-up · prune");
    expect(title.length).toBeLessThanOrEqual(60);
    expect(description.length).toBeLessThanOrEqual(160);
  }
  expect(landing(false).description).toBe(
    "A free personal kanban board in your browser. No account, no ads, open source. Your tasks stay on your device.",
  );
  expect(landing(true).description).toBe(
    "A free personal kanban board in your browser. No account, no ads, open source. Tasks stay on your device unless you turn on end-to-end encrypted sync.",
  );
});

test("the small things are the same six in both builds, and each is in the code", () => {
  const titles = (sync: boolean) => landing(sync).more.cards.map((c) => c.title);
  expect(titles(true)).toEqual([
    "Projects",
    "Notes",
    "Keys",
    "Undo",
    "Reminders on your desktop",
    "Light and dark",
  ]);
  expect(titles(false)).toEqual(titles(true));
  const more = JSON.stringify(landing(true).more);
  // BoardApp.vue: `n` focuses the task box. quickadd.ts: a `p0` to `p5` prefix sets the priority.
  expect(more).toContain("Press n to start a task");
  expect(more).toContain("Begin the line with p1");
  // board.ts: the reminder is tagged by day, and it is shown from the open board.
  expect(more).toContain("once-a-day");
  expect(more).toContain("It needs the board open in a tab.");
  // board.ts: Undo sits on the delete toast for UNDO_MS, so no number is promised.
  expect(more).toContain("for the next few seconds");
});
