import { expect, test } from "vitest";
import { parseQuickAdd, titleValid } from "./quickadd";

test("a prefix sets priority and strips itself", () => {
  expect(parseQuickAdd("p1 call the bank", null)).toEqual({
    title: "call the bank",
    priority: 1,
    viaPrefix: true,
  });
});

test("the digit wins over the picker, upper case and extra spaces work", () => {
  expect(parseQuickAdd("P0  x", 4)).toEqual({ title: "x", priority: 0, viaPrefix: true });
});

test("a bare p1 is a title", () => {
  expect(parseQuickAdd("p1", 3)).toEqual({ title: "p1", priority: 3, viaPrefix: false });
});

test("p1 with trailing space is a title", () => {
  expect(parseQuickAdd("p1 ", null)?.title).toBe("p1");
});

test("p6 is not a prefix", () => {
  expect(parseQuickAdd("p6 x", null)).toEqual({ title: "p6 x", priority: null, viaPrefix: false });
});

test("blank input is rejected", () => {
  expect(parseQuickAdd("   ", null)).toBeNull();
});

test("length is checked after the prefix is removed", () => {
  expect(parseQuickAdd("p1 " + "a".repeat(200), null)?.title).toHaveLength(200);
  expect(parseQuickAdd("p1 " + "a".repeat(201), null)).toBeNull();
  expect(parseQuickAdd("a".repeat(201), null)).toBeNull();
});

test("the title is trimmed", () => {
  expect(parseQuickAdd("  p2 hi  ", null)).toEqual({ title: "hi", priority: 2, viaPrefix: true });
  expect(parseQuickAdd("  hi  ", 5)).toEqual({ title: "hi", priority: 5, viaPrefix: false });
});

test("titleValid: 1 to 200 characters once trimmed", () => {
  expect(titleValid(" a ")).toBe(true);
  expect(titleValid(` ${"a".repeat(200)} `)).toBe(true);
  expect(titleValid("   ")).toBe(false);
  expect(titleValid("a".repeat(201))).toBe(false);
});
