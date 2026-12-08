import { expect, test } from "vitest";
import { MSG } from "./messages";

test("the purge confirm says task and project in the singular and the plural", () => {
  expect(MSG.confirmPurge(1, 1)).toBe(
    "This removes 1 deleted task and 1 deleted project for good. Export first if you might want them. A task edited on another device after this comes back.",
  );
  expect(MSG.confirmPurge(2, 0)).toBe(
    "This removes 2 deleted tasks and 0 deleted projects for good. Export first if you might want them. A task edited on another device after this comes back.",
  );
});
