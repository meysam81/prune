import { expect, test } from "vitest";
import { readConfig } from "./config";

test("sync is off without PUBLIC_API_URL", () => {
  expect(readConfig({})).toEqual({ apiUrl: null });
});

test("a valid PUBLIC_API_URL passes through", () => {
  expect(readConfig({ PUBLIC_API_URL: "https://api.example.com" })).toEqual({
    apiUrl: "https://api.example.com",
  });
});
