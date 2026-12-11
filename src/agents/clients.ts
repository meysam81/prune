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

/** The `env` of a JSON setup: the kit by reference, plus the read-only switch when asked. */
const envOf = (kit: string, readOnly: boolean): Record<string, string> =>
  readOnly ? { PRUNE_KIT: kit, PRUNE_READ_ONLY: "1" } : { PRUNE_KIT: kit };

/** One builder per format, called with the flag off and on, so the two forms cannot drift. */
const both = (build: (readOnly: boolean) => string): { code: string; readOnly: string } => ({
  code: build(false),
  readOnly: build(true),
});

/**
 * How each client starts prune-mcp. Every form reads the kit from the environment or asks
 * for it, so no configuration file holds it; the exact version is always named.
 */
export function clients(version: string): Client[] {
  const args = ["-y", `${PACKAGE}@${version}`];
  const fromShell =
    "Put PRUNE_KIT in the environment the client starts from, for example in your shell profile.";
  return [
    {
      id: "claude-code",
      name: "Claude Code",
      intro: "Add this to .mcp.json in a project, or to your user configuration.",
      file: ".mcp.json",
      ...both((ro) =>
        json({
          mcpServers: { prune: { command: "npx", args, env: envOf("${PRUNE_KIT}", ro) } },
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
          mcpServers: { prune: { command: "npx", args, env: envOf("${env:PRUNE_KIT}", ro) } },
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
              env: envOf("${PRUNE_KIT}", ro),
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
          ...(ro ? ["", "[mcp_servers.prune.env]", 'PRUNE_READ_ONLY = "1"'] : []),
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
          mcpServers: { prune: { command: "npx", args, env: envOf("$PRUNE_KIT", ro) } },
        }),
      ),
      note: fromShell,
    },
  ];
}
