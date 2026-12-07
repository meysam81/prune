import { expect, test } from "vitest";
import { readSiteUrl } from "./build-env";

const ERR_REQUIRED = "SITE_URL is required for a build.";
const ERR_SHAPE =
  "SITE_URL must be https://<host>, or http://localhost or http://127.0.0.1 with any port.";

test.each([
  ["https://example.com", "build", "https://example.com"],
  ["https://example.com/", "build", "https://example.com"],
  ["http://localhost:4321", "build", "http://localhost:4321"],
  ["http://127.0.0.1:8080", "build", "http://127.0.0.1:8080"],
  [undefined, "dev", "http://localhost:4321"],
  [undefined, "preview", "http://localhost:4321"],
] as const)("accepts %s for %s", (raw, cmd, want) =>
  expect(readSiteUrl(raw, cmd)).toEqual({ siteUrl: want, errors: [] }),
);

test.each([
  [undefined, ERR_REQUIRED],
  ["", ERR_REQUIRED],
  ["http://example.com", ERR_SHAPE],
  ["https://example.com/app", ERR_SHAPE],
  ["https://example.com/?a=1", ERR_SHAPE],
  ["https://u:p@example.com", ERR_SHAPE],
  ["not a url", ERR_SHAPE],
] as const)("rejects %s for build", (raw, err) =>
  expect(readSiteUrl(raw, "build").errors).toEqual([err]),
);
