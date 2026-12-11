import { expect, test } from "vitest";
import readme from "../README.md?raw";
import { SITE } from "./site";

test("the landing page's self-host command is the README's", () => {
  expect(readme).toContain(SITE.dockerRun);
});
