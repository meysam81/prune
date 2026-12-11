# Contributing

Bug reports and fixes are welcome. For a security problem, follow [SECURITY.md](SECURITY.md)
instead of opening an issue.

Commit subjects follow Conventional Commits: release-please builds the changelog and the next
version from them, and a `docs:` commit does not cause a release.

## Develop

```sh
nix develop
bun install
just check   # Go lint and tests, then typecheck, lint, token check, unit tests
just e2e     # build, then the Playwright tests
just e2e-sync # the sync build, the Go API, two browsers (scripts/e2e-sync.sh; ports: E2E_SYNC_API_PORT 18080, E2E_SYNC_SITE_PORT 14322)
# The three browser suites (e2e, e2e:ui, e2e-sync) share dist/: never run two at once in one worktree.
just e2e-mcp        # the MCP server: its built file over stdio against the Go API (scripts/e2e-mcp.sh; port: E2E_MCP_API_PORT 18090)
bun run build:mcp   # mcp/dist/prune-mcp.js, the local MCP server in one file
just test           # Go tests with the race detector
just lint           # golangci-lint
just build          # the prune binary
just release-check  # snapshot-build the release binaries and check the host's one
```

The environment variables are in [docs/operating.md](docs/operating.md#environment).
