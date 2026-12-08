import { expect, test } from "vitest";
import { connectSrc, readPublicEnv, readSiteUrl } from "./build-env";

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

const ERR_API =
  "PUBLIC_API_URL must be https://<host>, or http://localhost or http://127.0.0.1 with any port.";

test.each([
  ["https://api.example.com", "https://api.example.com"],
  ["http://localhost:8787", "http://localhost:8787"],
  ["http://127.0.0.1:8787", "http://127.0.0.1:8787"],
  [undefined, null],
  ["", null],
] as const)("accepts PUBLIC_API_URL %s", (raw, want) =>
  expect(readPublicEnv({ PUBLIC_API_URL: raw }, "build")).toEqual({ apiUrl: want, errors: [] }),
);

test.each(["http://example.com", "https://api.example.com/v1", "https://u:p@x.com"])(
  "rejects PUBLIC_API_URL %s",
  (raw) =>
    expect(readPublicEnv({ PUBLIC_API_URL: raw }, "build")).toEqual({
      apiUrl: null,
      errors: [ERR_API],
    }),
);

test("connectSrc names the API origin only when sync is on", () => {
  expect(connectSrc(null)).toBe("connect-src 'self'");
  expect(connectSrc("https://api.example.com")).toBe("connect-src 'self' https://api.example.com");
});

test.each([
  "https://*.example.com",
  "https://api.example.com;",
  "https://api.example.com?",
  "https://api.example.com#",
  "https://%41.com",
  "https://api.example.com ",
])("rejects PUBLIC_API_URL %j as a CSP source", (raw) =>
  expect(readPublicEnv({ PUBLIC_API_URL: raw }, "build")).toEqual({
    apiUrl: null,
    errors: [ERR_API],
  }),
);

test("rejects a SITE_URL with a CSP-breaking character", () =>
  expect(readSiteUrl("https://*.example.com", "build").errors).toEqual([ERR_SHAPE]));
