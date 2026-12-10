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
  lang: "sh" | "json" | "toml";
  /** One sentence below the snippet. */
  note: string | null;
}

/** The Claude Desktop bundle attached to the release of `version`. */
export function bundleUrl(version: string): string {
  return `${SITE.source}/releases/download/v${version}/prune-mcp_${version}.mcpb`;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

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
      code: json({
        mcpServers: { prune: { command: "npx", args, env: { PRUNE_KIT: "${PRUNE_KIT}" } } },
      }),
      lang: "json",
      note: fromShell,
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop",
      intro:
        "Download the bundle and open it. Claude Desktop asks for your Recovery Kit and keeps it in your system keychain.",
      file: null,
      code: bundleUrl(version),
      lang: "sh",
      note: null,
    },
    {
      id: "cursor",
      name: "Cursor",
      intro: "Add this to your MCP configuration.",
      file: "~/.cursor/mcp.json",
      code: json({
        mcpServers: { prune: { command: "npx", args, env: { PRUNE_KIT: "${env:PRUNE_KIT}" } } },
      }),
      lang: "json",
      note: fromShell,
    },
    {
      id: "vscode",
      name: "VS Code",
      intro: "Add this to your workspace. VS Code asks for the kit once and stores it for you.",
      file: ".vscode/mcp.json",
      code: json({
        inputs: [
          { type: "promptString", id: "prune-kit", description: "Recovery Kit", password: true },
        ],
        servers: {
          prune: { type: "stdio", command: "npx", args, env: { PRUNE_KIT: "${input:prune-kit}" } },
        },
      }),
      lang: "json",
      note: null,
    },
    {
      id: "codex",
      name: "Codex CLI",
      intro: "Add this to your configuration.",
      file: "~/.codex/config.toml",
      code: [
        "[mcp_servers.prune]",
        'command = "npx"',
        `args = ["-y", "${PACKAGE}@${version}"]`,
        'env_vars = ["PRUNE_KIT"]',
      ].join("\n"),
      lang: "toml",
      note: fromShell,
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      intro: "Add this to your settings.",
      file: "~/.gemini/settings.json",
      code: json({
        mcpServers: { prune: { command: "npx", args, env: { PRUNE_KIT: "$PRUNE_KIT" } } },
      }),
      lang: "json",
      note: fromShell,
    },
  ];
}
