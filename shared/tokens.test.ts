import { expect, test } from "vitest";
import css from "./design-tokens.css?raw";
import { contrast, parseTokens } from "./tokens";

test("parseTokens resolves a two-step alias chain", () => {
  const { light } = parseTokens(":root { --a: #112233; --b: var(--a); --c: var(--b); }");
  expect(light.get("--c")).toBe("#112233");
});

test("dark overrides light, and aliases follow the override", () => {
  const { light, dark } = parseTokens(`
    :root { --a: #111111; --b: var(--a); --keep: #222222; }
    @media (prefers-color-scheme: dark) { :root { --a: #999999; } }
  `);
  expect(light.get("--b")).toBe("#111111");
  expect(dark.get("--a")).toBe("#999999");
  expect(dark.get("--b")).toBe("#999999");
  expect(dark.get("--keep")).toBe("#222222");
});

test("contrast of black on white is 21", () => {
  expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
});

const surfaces = ["bg", "well", "well-drop", "card", "card-hover", "card-done", "field"].map(
  (s) => `--color-${s}`,
);
const pairs: [string, string, number][] = [
  ...surfaces.flatMap(
    (s) =>
      [
        ["--color-text", s, 4.5],
        ["--color-text-muted", s, 4.5],
      ] as [string, string, number][],
  ),
  ["--color-on-accent", "--color-accent", 4.5],
  ["--color-on-accent", "--color-accent-hover", 4.5],
  ["--color-notice-text", "--color-notice-bg", 4.5],
  ["--color-inverse-text", "--color-inverse-bg", 4.5],
  ["--button-danger-text", "--button-on-card-bg", 4.5],
  ["--menu-text", "--menu-bg", 4.5],
  ...[0, 1, 2, 3, 4].map(
    (n) => [`--chip-p${n}-text`, `--chip-p${n}-bg`, 4.5] as [string, string, number],
  ),
  ["--chip-p5-text", "--color-card", 4.5],
  ["--chip-p5-text", "--color-card-done", 4.5],
  ["--chip-none-text", "--color-card", 4.5],
  ["--chip-none-text", "--color-card-done", 4.5],
  ...["bg", "well", "card", "card-done"].map(
    (s) => ["--color-focus", `--color-${s}`, 3] as [string, string, number],
  ),
  ["--focus-on-inverse", "--color-inverse-bg", 3],
];

const schemes = parseTokens(css);
for (const scheme of ["light", "dark"] as const) {
  const tokens = schemes[scheme];
  for (const [fg, bg, floor] of pairs) {
    test(`${fg} on ${bg} ≥ ${floor} (${scheme})`, () => {
      const f = tokens.get(fg);
      const b = tokens.get(bg);
      expect(f, `${fg} defined`).toBeDefined();
      expect(b, `${bg} defined`).toBeDefined();
      expect(contrast(f!, b!)).toBeGreaterThanOrEqual(floor);
    });
  }
}
