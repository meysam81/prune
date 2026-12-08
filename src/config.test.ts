import { expect, test } from "vitest";
import { config } from "./config";

test("the test build has sync off", () => {
  expect(config.api).toEqual({ mode: "off" });
});
