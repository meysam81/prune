import { describe, expect, test } from "vitest";
import { PRODID, buildIcs, escapeText, foldLine } from "./ics";
import { makeTask } from "./test-fixtures";

const enc = new TextEncoder();
const lens = (s: string) =>
  foldLine(s)
    .split("\r\n")
    .map((l) => enc.encode(l).length);

/** The inverse of folding, the way a parser unfolds. */
const unfold = (s: string) => s.replaceAll("\r\n ", "");

describe("foldLine", () => {
  // Vectors counted by hand, octet by octet (a=1, é=2, 日=3, emoji=4), not with TextEncoder.
  test.each([
    ["67 a", "SUMMARY:" + "a".repeat(67), [75]],
    ["68 a", "SUMMARY:" + "a".repeat(68), [75, 2]],
    ["141 a", "SUMMARY:" + "a".repeat(141), [75, 75]],
    ["142 a", "SUMMARY:" + "a".repeat(142), [75, 75, 2]],
    ["34 é", "SUMMARY:" + "é".repeat(34), [74, 3]],
    ["66 a and an emoji", "SUMMARY:" + "a".repeat(66) + "😀", [74, 5]],
    ["23 日", "SUMMARY:" + "日".repeat(23), [74, 4]],
    // the edges of the 1, 2, 3 and 4 octet ranges: U+007F | U+0080, U+07FF | U+0800, U+FFFF | U+10000
    ["34 U+0080", "SUMMARY:" + "\u0080".repeat(34), [74, 3]],
    ["68 U+007F", "SUMMARY:" + "\u007f".repeat(68), [75, 2]],
    ["34 U+07FF", "SUMMARY:" + "\u07ff".repeat(34), [74, 3]],
    ["23 U+0800", "SUMMARY:" + "\u0800".repeat(23), [74, 4]],
    ["23 U+FFFF", "SUMMARY:" + "\uffff".repeat(23), [74, 4]],
    ["17 U+10000", "SUMMARY:" + "\u{10000}".repeat(17), [72, 5]],
  ])("%s", (_, line, want) => {
    expect(unfold(foldLine(line))).toBe(line);
    expect(lens(line)).toEqual(want);
    for (const n of lens(line)) expect(n).toBeLessThanOrEqual(75);
    expect(foldLine(line).endsWith("\r\n")).toBe(false);
  });
});

describe("escapeText", () => {
  test("backslash, semicolon and comma are escaped", () => {
    expect(escapeText("a\\b;c,d")).toBe("a\\\\b\\;c\\,d");
  });
  test.each([
    ["LF", "a\nb"],
    ["CRLF", "a\r\nb"],
    ["a lone CR", "a\rb"],
  ])("%s becomes one literal backslash-n", (_, s) => {
    expect(escapeText(s)).toBe("a\\nb");
  });
  test("other control characters go, a tab stays, emoji, CJK and combining marks are untouched", () => {
    expect(escapeText("a\x0Bb\x0Cc\x00d\x7Fe\tf")).toBe("abcde\tf");
    expect(escapeText("🎉 日本 é")).toBe("🎉 日本 é");
  });
});

describe("buildIcs", () => {
  const T = (over: object) =>
    ({
      ...makeTask({
        id: "6f1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c11",
        updatedAt: "2026-12-01T09:00:00.000Z",
      }),
      due: "2026-12-15",
      ...over,
    }) as ReturnType<typeof makeTask> & { due: string };

  test("one task, exactly", () => {
    expect(buildIcs([T({ title: "renew passport" })])).toBe(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        `PRODID:${PRODID}`,
        "BEGIN:VEVENT",
        "UID:6f1c1b7e-4d0a-4f43-9a51-2a4f0e8d7c11@prune",
        "DTSTAMP:20261201T090000Z",
        "DTSTART;VALUE=DATE:20261215",
        "DTEND;VALUE=DATE:20261216",
        "SUMMARY:renew passport",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    );
  });

  test("CRLF throughout, no bare LF, no alarm, no description", () => {
    const out = buildIcs([T({ title: "x" })]);
    expect(/(?<!\r)\n/.test(out)).toBe(false);
    expect(out.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(out).not.toMatch(/VALARM|DESCRIPTION/);
  });

  test("no tasks: an empty calendar", () => {
    expect(buildIcs([])).toBe(
      `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:${PRODID}\r\nEND:VCALENDAR\r\n`,
    );
  });

  test.each([
    ["2026-12-31", "20270101"],
    ["2026-01-31", "20260201"],
    ["2026-02-28", "20260301"],
    ["2024-02-28", "20240229"],
    ["2024-02-29", "20240301"],
    ["2100-02-28", "21000301"],
    ["0001-12-31", "00020101"],
  ])("DTEND of %s is %s", (due, end) => {
    expect(buildIcs([T({ due })])).toContain(`\r\nDTEND;VALUE=DATE:${end}\r\n`);
  });

  test("9999-12-31 has a DTSTART and no DTEND", () => {
    const out = buildIcs([T({ due: "9999-12-31" })]);
    expect(out).toContain("DTSTART;VALUE=DATE:99991231");
    expect(out).not.toContain("DTEND");
  });

  test("0001-01-01 is a four-digit date", () => {
    expect(buildIcs([T({ due: "0001-01-01" })])).toContain("DTSTART;VALUE=DATE:00010101");
  });

  test("a hostile title folds without splitting the emoji, and unfolds and unescapes to the title", () => {
    const title = "🎉 Pay rent, taxes; fees\\ and\nmore " + "日本語🎉".repeat(12);
    const out = buildIcs([T({ title })]);
    for (const l of out.split("\r\n")) expect(enc.encode(l).length).toBeLessThanOrEqual(75);
    const line = unfold(out)
      .split("\r\n")
      .find((l) => l.startsWith("SUMMARY:"))!;
    const back = line
      .slice("SUMMARY:".length)
      .replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c));
    expect(back).toBe(title);
    expect(out).not.toContain("�");
  });
});
