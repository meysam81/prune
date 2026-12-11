# Security Policy

## Supported versions

| Version        | Supported                     |
| -------------- | ----------------------------- |
| latest release | security fixes                |
| older releases | upgrade to the latest release |

## Reporting a vulnerability

Report privately through GitHub's
[security advisory form](https://github.com/meysam81/prune/security/advisories/new).
Please do not open a public issue for a security defect.

Include what you have: the affected version, a description of the impact and,
if you have one, a minimal reproducer. A failing Go test is the most useful
thing you can send.

Expect an initial response within seven days. Confirmed issues are fixed on a
branch, released, and then disclosed in an advisory crediting the reporter
unless anonymity is requested.

## Scope

In scope: the API under `cmd/` and `internal/`, the release pipeline and its
signatures, the web app's handling of the board, and the local MCP server
under `mcp/`.

Out of scope:

- A compromised host or browser.
- Cloudflare or GitHub account takeover.
- Vulnerabilities in a dependency that prune does not reach; report those
  upstream.
