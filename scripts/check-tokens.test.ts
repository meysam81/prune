import { expect, test } from "vitest";
import { findColorLiterals } from "./check-tokens";

test("finds a hex colour in a style block with its 1-based line", () => {
  const src = ["<div>x</div>", "<style>", "  color: #fff;", "</style>"].join("\n");
  expect(findColorLiterals(src)).toEqual([3]);
});

test("finds rgb() inside a style attribute", () => {
  const src = ["<div>", '  <p style="color: rgb(1 2 3)">x</p>', "</div>"].join("\n");
  expect(findColorLiterals(src)).toEqual([2]);
});

test("ignores anchors, svg attributes and numeric entities", () => {
  const src = [
    '<a href="#add">add</a>',
    '<svg><path fill="#123456" /></svg>',
    "<p>a &#123; b</p>",
  ].join("\n");
  expect(findColorLiterals(src)).toEqual([]);
});
