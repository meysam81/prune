import { expect, test } from "vitest";
import {
  apiOrigin,
  apiBase,
  connectSrc,
  readAnalyticsEnv,
  readMcpEnv,
  readOperatorEnv,
  readPublicEnv,
  readSiteUrl,
} from "./build-env";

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
])("rejects PUBLIC_API_URL %j", (raw) => expect(api(raw)).toEqual({ api: OFF, errors: [ERR_API] }));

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

const OPERATOR = {
  PUBLIC_OPERATOR_NAME: "Developer Friendly OÜ",
  PUBLIC_CONTACT_EMAIL: "privacy@dmarcguard.io",
  PUBLIC_OPERATOR_DETAILS:
    "registry code 16511866, Jõe tn 3-304, Kesklinna linnaosa, 10151 Tallinn, Harju maakond, Estonia",
};

test("readOperatorEnv: all three valid give the operator", () => {
  expect(readOperatorEnv({ ...OPERATOR, PUBLIC_CONTACT_EMAIL: " privacy@dmarcguard.io " })).toEqual(
    {
      operator: {
        name: OPERATOR.PUBLIC_OPERATOR_NAME,
        email: OPERATOR.PUBLIC_CONTACT_EMAIL,
        details: OPERATOR.PUBLIC_OPERATOR_DETAILS,
      },
      errors: [],
    },
  );
});

test.each([[{}], [{ PUBLIC_OPERATOR_NAME: "  ", PUBLIC_CONTACT_EMAIL: "" }]])(
  "readOperatorEnv: none gives null and no errors (%j)",
  (env) => expect(readOperatorEnv(env)).toEqual({ operator: null, errors: [] }),
);

test.each([
  [["PUBLIC_OPERATOR_NAME"], ["PUBLIC_CONTACT_EMAIL", "PUBLIC_OPERATOR_DETAILS"]],
  [["PUBLIC_CONTACT_EMAIL"], ["PUBLIC_OPERATOR_NAME", "PUBLIC_OPERATOR_DETAILS"]],
  [["PUBLIC_OPERATOR_DETAILS"], ["PUBLIC_OPERATOR_NAME", "PUBLIC_CONTACT_EMAIL"]],
  [["PUBLIC_OPERATOR_NAME", "PUBLIC_CONTACT_EMAIL"], ["PUBLIC_OPERATOR_DETAILS"]],
] as const)("readOperatorEnv: a partial set (%j) errors naming %j", (given, missing) => {
  const env = Object.fromEntries(given.map((k) => [k, OPERATOR[k]]));
  const { operator, errors } = readOperatorEnv(env);
  expect(operator).toBeNull();
  expect(errors).toHaveLength(1);
  for (const name of missing) expect(errors[0]).toContain(name);
  expect(errors[0]).toContain(missing.length === 1 ? " is missing." : " are missing.");
  for (const name of given) expect(errors[0]).not.toMatch(new RegExp(`${name} (is|are) missing`));
});

test.each(["not an email", "a@b", "a b@c.d", "@c.d"])(
  "readOperatorEnv: the email %j is refused",
  (bad) => {
    const { operator, errors } = readOperatorEnv({ ...OPERATOR, PUBLIC_CONTACT_EMAIL: bad });
    expect(operator).toBeNull();
    expect(errors).toEqual(["PUBLIC_CONTACT_EMAIL must be an email address."]);
  },
);

const ANALYTICS = {
  PUBLIC_POSTHOG_KEY: "phc_abc123",
  PUBLIC_POSTHOG_HOST: "https://t.example.com/",
};

test("analytics is off without its variables and on with both", () => {
  expect(readAnalyticsEnv({})).toEqual({ analytics: null, errors: [] });
  expect(readAnalyticsEnv({ PUBLIC_POSTHOG_KEY: " ", PUBLIC_POSTHOG_HOST: "" })).toEqual({
    analytics: null,
    errors: [],
  });
  expect(readAnalyticsEnv(ANALYTICS)).toEqual({
    analytics: { key: "phc_abc123", host: "https://t.example.com" },
    errors: [],
  });
});

test.each([
  ["PUBLIC_POSTHOG_KEY", "PUBLIC_POSTHOG_HOST"],
  ["PUBLIC_POSTHOG_HOST", "PUBLIC_POSTHOG_KEY"],
] as const)("analytics with only %s names %s as missing", (set, missing) => {
  const r = readAnalyticsEnv({ [set]: ANALYTICS[set] });
  expect(r.analytics).toBeNull();
  expect(r.errors).toEqual([
    `Set both PUBLIC_POSTHOG_KEY and PUBLIC_POSTHOG_HOST or neither: ${missing} is missing.`,
  ]);
});

test.each([
  [{ PUBLIC_POSTHOG_KEY: "abc" }, /PUBLIC_POSTHOG_KEY must be/],
  [{ PUBLIC_POSTHOG_KEY: "phc_a'b" }, /PUBLIC_POSTHOG_KEY must be/],
  [{ PUBLIC_POSTHOG_HOST: "https://t.example.com/x" }, /PUBLIC_POSTHOG_HOST must be/],
  [{ PUBLIC_POSTHOG_HOST: "http://t.example.com" }, /PUBLIC_POSTHOG_HOST must be/],
  [{ PUBLIC_POSTHOG_HOST: "https://*.example.com" }, /PUBLIC_POSTHOG_HOST must be/],
])("rejects analytics %j", (bad, message) => {
  const r = readAnalyticsEnv({ ...ANALYTICS, ...bad });
  expect(r.analytics).toBeNull();
  expect(r.errors).toHaveLength(1);
  expect(r.errors[0]).toMatch(message);
});

test("connectSrc adds the analytics host after the API origin", () => {
  const a = { key: "phc_abc123", host: "https://t.example.com" };
  expect(connectSrc(OFF, a)).toBe("connect-src 'self' https://t.example.com");
  expect(connectSrc({ mode: "origin", origin: "https://api.example.com" }, a)).toBe(
    "connect-src 'self' https://api.example.com https://t.example.com",
  );
  expect(connectSrc(OFF, null)).toBe("connect-src 'self'");
});

const SAME = { mode: "same-origin" } as const;

test("PUBLIC_MCP_VERSION is a plain version, or absent", () => {
  expect(readMcpEnv({}, SAME)).toEqual({ version: null, errors: [] });
  expect(readMcpEnv({ PUBLIC_MCP_VERSION: "  \n" }, SAME)).toEqual({ version: null, errors: [] });
  expect(readMcpEnv({ PUBLIC_MCP_VERSION: " 1.2.3\n" }, SAME)).toEqual({
    version: "1.2.3",
    errors: [],
  });
  for (const bad of ["v1.2.3", "1.2", "1.2.3-rc.1", "latest", "1.2.3 4", "^1.2.3"]) {
    expect(readMcpEnv({ PUBLIC_MCP_VERSION: bad }, SAME)).toEqual({
      version: null,
      errors: ["PUBLIC_MCP_VERSION must be a plain version like 1.2.3."],
    });
  }
});

test("a version without sync is an error", () => {
  expect(readMcpEnv({ PUBLIC_MCP_VERSION: "1.2.3" }, { mode: "off" })).toEqual({
    version: null,
    errors: ["PUBLIC_MCP_VERSION needs PUBLIC_API_URL: the agents page is for a build with sync."],
  });
});

test("the version's errors come in one pass, and a malformed API URL keeps its own error", () => {
  expect(readMcpEnv({ PUBLIC_MCP_VERSION: "v1" }, { mode: "off" }).errors).toEqual([
    "PUBLIC_MCP_VERSION must be a plain version like 1.2.3.",
    "PUBLIC_MCP_VERSION needs PUBLIC_API_URL: the agents page is for a build with sync.",
  ]);
  const env = { PUBLIC_MCP_VERSION: "1.2.3", PUBLIC_API_URL: "ftp://x" };
  expect(readPublicEnv(env).errors).toHaveLength(1);
  expect(readMcpEnv(env, readPublicEnv(env).api).errors).toEqual([]);
});

test("the API's origin for a program outside the browser", () => {
  expect(apiOrigin({ mode: "origin", origin: "https://sync.example.org" }, "https://x.org")).toBe(
    "https://sync.example.org",
  );
  expect(apiOrigin(SAME, "https://board.example.org/")).toBe("https://board.example.org");
  expect(() => apiOrigin({ mode: "off" }, "https://x.org")).toThrow();
});

test("no version without sync is fine", () => {
  expect(readMcpEnv({}, { mode: "off" })).toEqual({ version: null, errors: [] });
});
