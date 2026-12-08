import { expect, test } from "vitest";
import { apiBase, connectSrc, readPublicEnv, readSiteUrl } from "./build-env";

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
  "PUBLIC_API_URL must be https://<host>, same-origin, or http://localhost or http://127.0.0.1 with any port.";
const OFF = { mode: "off" } as const;
const api = (v: string | undefined) => readPublicEnv({ PUBLIC_API_URL: v });

test.each([undefined, "", "  \n"])("PUBLIC_API_URL %j is off", (raw) =>
  expect(api(raw)).toEqual({ api: OFF, errors: [] }),
);

test.each(["same-origin", " same-origin\n"])("PUBLIC_API_URL %j is same-origin", (raw) =>
  expect(api(raw)).toEqual({ api: { mode: "same-origin" }, errors: [] }),
);

test.each(["Same-Origin", "same-origin/"])("rejects PUBLIC_API_URL %j", (raw) =>
  expect(api(raw)).toEqual({ api: OFF, errors: [ERR_API] }),
);

test.each([
  ["https://api.example.com", "https://api.example.com"],
  ["https://api.example.com/", "https://api.example.com"],
  ["http://localhost:8787", "http://localhost:8787"],
  ["http://127.0.0.1:18080", "http://127.0.0.1:18080"],
  ["https://192.0.2.1:8443", "https://192.0.2.1:8443"],
] as const)("accepts PUBLIC_API_URL %s", (raw, origin) =>
  expect(api(raw)).toEqual({ api: { mode: "origin", origin }, errors: [] }),
);

test.each([
  "API.Example.com:443",
  "http://example.com",
  "https://api.example.com/v1",
  "https://u:p@x.com",
  "https://[::1]",
  "https://api.example.com;",
  "https://*.example.com",
  "https://%41.com",
  "https://api.example.com?",
  "https://api.example.com#",
  "https://api .example.com",
])("rejects PUBLIC_API_URL %j", (raw) =>
  expect(api(raw)).toEqual({ api: OFF, errors: [ERR_API] }),
);

test("connectSrc and apiBase follow the three states", () => {
  const origin = { mode: "origin", origin: "https://api.example.com" } as const;
  expect(connectSrc(OFF)).toBe("connect-src 'self'");
  expect(connectSrc({ mode: "same-origin" })).toBe("connect-src 'self'");
  expect(connectSrc(origin)).toBe("connect-src 'self' https://api.example.com");
  expect(apiBase(OFF)).toBeNull();
  expect(apiBase({ mode: "same-origin" })).toBe("");
  expect(apiBase(origin)).toBe("https://api.example.com");
});

test("SITE_URL tolerates surrounding whitespace, not inner", () => {
  expect(readSiteUrl(" https://example.com\n", "build")).toEqual({
    siteUrl: "https://example.com",
    errors: [],
  });
  expect(readSiteUrl("https://exa mple.com", "build").errors).toEqual([ERR_SHAPE]);
});

test("rejects a SITE_URL with a CSP-breaking character", () =>
  expect(readSiteUrl("https://*.example.com", "build").errors).toEqual([ERR_SHAPE]));
