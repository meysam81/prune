import { SITE } from "../../shared/site";

export const PACKAGE = "@prune-day/mcp";

export interface Client {
  id: string;
  name: string;
  /** One sentence above the snippet. */
  intro: string;
  /** Where the snippet goes; null when it is not a file. */
  file: string | null;
  code: string;
  /** The same setup with the write tools off; null where the client has its own switch. */
  readOnly: string | null;
  /** One sentence below the snippet. */
  note: string | null;
}

/** The Claude Desktop bundle attached to the release of `version`. */
export function bundleUrl(version: string): string {
  return `${SITE.source}/releases/download/v${version}/prune-mcp_${version}.mcpb`;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/**
 * The `env` of a JSON setup: the kit by reference, this build's own API when it has one (null:
 * the package's default applies), plus the read-only switch when asked.
 */
const envOf = (kit: string, own: string | null, readOnly: boolean): Record<string, string> => ({
  PRUNE_KIT: kit,
  ...(own === null ? {} : { PRUNE_API_URL: own }),
  ...(readOnly ? { PRUNE_READ_ONLY: "1" } : {}),
});

/** One builder per format, called with the flag off and on, so the two forms cannot drift. */
const both = (build: (readOnly: boolean) => string): { code: string; readOnly: string } => ({
  code: build(false),
  readOnly: build(true),
});

/**
 * How each client starts prune-mcp. Every form reads the kit from the environment or asks
 * for it, so no configuration file holds it; the exact version is always named. `api` is the
 * origin this build's board syncs with: when it is not the official one every setup names it,
 * and the Claude Desktop bundle, which has no setting for another server, is left out.
 */
export function clients(version: string, api: string): Client[] {
  const own = api === SITE.api ? null : api;
  const args = ["-y", `${PACKAGE}@${version}`];
  const fromShell =
    "Put PRUNE_KIT in the environment the client starts from, for example in your shell profile.";
  const list: Client[] = [
    {
      id: "claude-code",
      name: "Claude Code",
      intro: "Add this to .mcp.json in a project, or to your user configuration.",
      file: ".mcp.json",
      ...both((ro) =>
        json({
          mcpServers: { prune: { command: "npx", args, env: envOf("${PRUNE_KIT}", own, ro) } },
        }),
      ),
      note: fromShell,
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop",
      intro:
        "Download the bundle and open it. Claude Desktop asks for your Recovery Kit and keeps it in your system keychain.",
      file: null,
      code: bundleUrl(version),
      readOnly: null,
      note: null,
    },
    {
      id: "cursor",
      name: "Cursor",
      intro: "Add this to your MCP configuration.",
      file: "~/.cursor/mcp.json",
      ...both((ro) =>
        json({
          mcpServers: { prune: { command: "npx", args, env: envOf("${env:PRUNE_KIT}", own, ro) } },
        }),
      ),
      note: fromShell,
    },
    {
      id: "vscode",
      name: "VS Code",
      intro: "Add this to your Copilot MCP configuration.",
      file: "~/.copilot/mcp-config.json",
      ...both((ro) =>
        json({
          mcpServers: {
            prune: {
              type: "stdio",
              command: "npx",
              args,
              tools: ["*"],
              env: envOf("${PRUNE_KIT}", own, ro),
            },
          },
        }),
      ),
      note: fromShell,
    },
    {
      id: "codex",
      name: "Codex CLI",
      intro: "Add this to your configuration.",
      file: "~/.codex/config.toml",
      ...both((ro) =>
        [
          "[mcp_servers.prune]",
          'command = "npx"',
          `args = ["-y", "${PACKAGE}@${version}"]`,
          'env_vars = ["PRUNE_KIT"]',
          ...(own === null && !ro ? [] : ["", "[mcp_servers.prune.env]"]),
          ...(own === null ? [] : [`PRUNE_API_URL = "${own}"`]),
          ...(ro ? ['PRUNE_READ_ONLY = "1"'] : []),
        ].join("\n"),
      ),
      note: fromShell,
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      intro: "Add this to your settings.",
      file: "~/.gemini/settings.json",
      ...both((ro) =>
        json({
          mcpServers: { prune: { command: "npx", args, env: envOf("$PRUNE_KIT", own, ro) } },
        }),
      ),
      note: fromShell,
    },
  ];
  return own === null ? list : list.filter((c) => c.id !== "claude-desktop");
}
