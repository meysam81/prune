# prune

A personal kanban board. It is a static Astro site with a single Vue island, hosted on GitHub Pages. Tasks live in the browser; nothing is sent to a server.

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

## Environment

| Variable                  | Used by        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SITE_URL`                | build          | Public origin, `https://<host>`. Required for `bun run build`. `http://localhost` or `http://127.0.0.1` is accepted for local builds. Dev and preview default to `http://localhost:4321`.                                                                                                                                                                                                                                                                                                                                      |
| `PUBLIC_API_URL`          | build          | The sync API's origin, read at build time by the site: an `https` origin (the API on another origin), the literal `same-origin` (the site and the API share an origin, which the default Docker image builds with), or unset (sync stays hidden). A value in a `.env` file is ignored; only the build environment counts.                                                                                                                                                                                                      |
| `PUBLIC_OPERATOR_NAME`    | build          | Who runs this copy of prune, printed on the privacy and terms pages. Set all three operator variables or none; with none the pages say "This copy of prune has no operator configured." A partial set stops the build. Only a build that names its operator asks to be found: without one every page carries `noindex`, `robots.txt` closes the markdown and `llms.txt` copies, and no sitemap is written, so a self-hosted copy does not compete with the official site in search.                                            |
| `PUBLIC_CONTACT_EMAIL`    | build          | The address the pages tell people to write to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PUBLIC_OPERATOR_DETAILS` | build          | The operator's registry code and address, as one line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PUBLIC_POSTHOG_KEY`      | build          | Turns on visit statistics: the PostHog project key (`phc_...`). Set it with `PUBLIC_POSTHOG_HOST` or not at all; one without the other stops the build. Unset, the build contains no analytics code and the privacy page says "No analytics."                                                                                                                                                                                                                                                                                  |
| `PUBLIC_POSTHOG_HOST`     | build          | The origin that receives the visit statistics, `https://<host>`: a PostHog reverse proxy or PostHog itself. The only origin added to the page's `connect-src`; no code is loaded from it.                                                                                                                                                                                                                                                                                                                                      |
| `PUBLIC_MCP_VERSION`      | build          | The published version of the `@prune-day/mcp` package, `X.Y.Z`. Set: the build has the `/agents/` page, whose setup commands name exactly this version, and the footer links to it. Unset: the build has no agents page. Needs `PUBLIC_API_URL`: without it the build stops. When that API is not the official one, the setups name it and the Claude Desktop bundle is not offered. Anything but a plain version stops the build. The official deploy sets it itself, only when the registry has that version and sync is on. |
| `PRUNE_LISTEN`            | `prune server` | Address to listen on, `host:port` with an explicit host. Default `127.0.0.1:8080`.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PRUNE_DB_PATH`           | `prune server` | Path of the SQLite database file, created (mode 0600) when missing. Required. A plain file path: not `:memory:`, not a `file:` URI.                                                                                                                                                                                                                                                                                                                                                                                            |
| `PRUNE_WEB_ORIGIN`        | `prune server` | Optional. The site's origin when it is served elsewhere than the API (`https://prune.day`, or `http://localhost[:port]` for development): turns CORS on for exactly that origin. Unset means same origin and no CORS headers.                                                                                                                                                                                                                                                                                                  |
| `PRUNE_TRUSTED_PROXIES`   | `prune server` | Optional. Comma-separated CIDRs (`127.0.0.0/8,::1/128`; a bare address is refused) of the reverse proxies in front of the server. Behind a proxy, list the proxy's range or every user shares one rate limit.                                                                                                                                                                                                                                                                                                                  |
| `PRUNE_MAX_BOARDS`        | `prune server` | Most boards the instance stores; beyond it new boards get `507`. Default `2000`.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `PRUNE_ALTCHA_COST`       | `prune server` | Work a client does to create a board (PBKDF2 iterations). `0` means the built-in default, otherwise `1000` to `50000`; anything else stops start-up.                                                                                                                                                                                                                                                                                                                                                                           |
| `PRUNE_LOG_LEVEL`         | `prune server` | Log level: `debug`, `info`, `warn`, `error` or `critical`. Default `info`. Any other value stops start-up.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `NO_COLOR`                | `prune server` | Set to any non-empty value to turn colour off in logs ([no-color.org](https://no-color.org)).                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### Sync API

`prune server` also serves the signed board API under `/api/v1`, for the site's optional encrypted sync. The server stores one ciphertext envelope per board and never sees the key.

- `GET /altcha/challenge` hands out a proof-of-work challenge; creating a board costs one solved challenge.
- `PUT /board` creates a board (`201`) or replaces its envelope (`200`) when the caller's `baseVer` is still the stored version; a lost race is `409` with the current envelope.
- `GET /board` returns the envelope with `ETag: "<ver>.<n>"` (`n` is the envelope's nonce); `If-None-Match` with that exact value answers `304`.
- `DELETE /board` removes the board.

Board requests carry `Authorization: Prune-Sig id=…, t=…, d=…, sig=…[, k=…]`: an Ed25519 signature over the method, the board id, a timestamp (within 120 seconds of the server's clock) and the SHA-256 of the request body. `GET` and `DELETE` carry no body (`d` is the SHA-256 of nothing): one that is announced, by a length or a transfer encoding, is refused with `invalid` before the signature is read. The board id never appears in a URL. Errors are `{"code","message"}` with one of `invalid`, `altcha`, `unauthorized`, `clock_skew`, `not_found`, `method_not_allowed`, `conflict`, `too_large`, `unsupported_media_type`, `rate_limited`, `unavailable` or `full`. Limits: 512 KiB of ciphertext per board, 64 MiB of writes per board per hour, 5 board creations per address per hour, 30 challenges per address per minute, 32 uploads arriving at once (2 per address) and 8 board transfers in flight (2 per address; an upload takes a transfer slot only once its body has arrived), and `PRUNE_MAX_BOARDS` boards.

### Commands

`prune server` runs the HTTP server. `prune version` and `prune --version` print the bare version on one line (`0.1.0`). `prune healthcheck` requests `/readyz` on `PRUNE_LISTEN` (it dials 127.0.0.1 when the host is empty or unspecified) and exits 0 on `200`. Any other word is an error with a suggestion, never a server start; `prune` alone prints the help and exits 1.

### Probes

`/healthz` and `/metrics` answer only a direct loopback connection that carries none of the proxy headers (`Via`, `Forwarded`, `X-Forwarded-*`, `X-Real-*`, `X-Client-*`, `CF-*`, `True-Client-*`). Behind a reverse proxy on the same host they stay closed. Containers and orchestrators use `prune healthcheck`, which probes the public `/readyz`. Every `/api/v1` request body is capped at 16 KiB unless a route sets its own cap.

## Agents

`mcp/` is a local [MCP](https://modelcontextprotocol.io) server: an AI assistant on your own
computer reads and changes a synced board through it, with your Recovery Kit. It is one more
device, so the server still stores only ciphertext. Setup for each assistant is on the site's
`/agents/` page; the package is [`@prune-day/mcp`](https://www.npmjs.com/package/@prune-day/mcp).

<!-- x-release-please-start-version -->

```sh
PRUNE_KIT="your Recovery Kit" npx -y @prune-day/mcp@0.4.0
```

<!-- x-release-please-end -->

| Variable          | Meaning                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PRUNE_KIT`       | The Recovery Kit. Read once, then removed from the process's environment. Never an argument: arguments show in `ps`.                                            |
| `PRUNE_KIT_FILE`  | Instead of `PRUNE_KIT`: the path of a file holding the kit. Set exactly one of the two.                                                                         |
| `PRUNE_API_URL`   | The sync API's origin: an https origin, or `http://localhost` or `http://127.0.0.1` with any port. Default `https://api.prune.day`; set it for a copy you host. |
| `PRUNE_READ_ONLY` | Any value but `0` or `false` (or empty): the tools that change the board are not offered.                                                                       |

It needs Node.js 22 or newer. It keeps nothing on disk, logs only to stderr, and talks to no
host but the sync API. It cannot create or delete a board, empty the trash or change the kit.

## Launch

The site deploys to GitHub Pages from a release tag, and only once the owner has done these steps in order:

1. Buy a domain.
2. In the repository's Settings → Pages, add the domain and verify it with the TXT record Pages shows.
3. At the DNS provider, add these records, not proxied:
   - apex `A`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - apex `AAAA`: `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153`
   - `www` `CNAME`: `<owner>.github.io`
4. Set the custom domain in Settings → Pages, and turn on "Enforce HTTPS" once the certificate is issued.
5. `gh variable set SITE_URL --body https://<domain>`
6. `gh variable set PAGES_DEPLOY --body true`. The site deploys when a release is published, not on every push; `PAGES_DEPLOY` is the kill switch: unset or anything but `true` and no deploy runs.

The deploy comes from Actions, so a `CNAME` file in the repository has no effect: the domain is set in Settings → Pages.

The deploy refuses to run unless `SITE_URL` and, when set, `PUBLIC_API_URL` are https origins: `https://<host>` with a lowercase host, an optional port, no path, query or user info, and no trailing slash on `PUBLIC_API_URL`. The repository variable `PUBLIC_API_URL` (the API's origin) is required when the repository variable `SYNC` is `true`. The deploy also refuses to run unless the three repository variables `PUBLIC_OPERATOR_NAME`, `PUBLIC_CONTACT_EMAIL` and `PUBLIC_OPERATOR_DETAILS` are set, because the privacy and terms pages name the operator; the build itself accepts none of them (a copy someone else builds, such as the Docker image, then says it has no operator configured, and its privacy page does not describe the official hosting). The build reads `PUBLIC_API_URL`, sets the page's `connect-src` from it and, only when it is set, includes the sync entry in the header and everything behind it; without it the build contains no sync code.

Visit statistics are optional and off by default. Set the repository variables `PUBLIC_POSTHOG_KEY` and `PUBLIC_POSTHOG_HOST` to turn them on: the site then sends a pageview, a page-leave and load timings for each page to that host, with PostHog's cookieless mode (no cookie, nothing in browser storage; "Cookieless server hash mode" must be enabled in the PostHog project, or PostHog drops the events). Clicks, typed text, session recordings and feature flags are never sent. The PostHog code is bundled with the site, and the privacy page describes the statistics only in such a build.

Once `PUBLIC_API_URL` is set, every release's site deploy first waits up to 30 minutes for the API to report that release's version at `/api/v1/version`. If it never does, that release's site is not deployed.

### The MCP server

A release publishes `mcp/` three ways (a Claude Desktop bundle on the GitHub release, the npm
package `@prune-day/mcp`, an entry in the MCP Registry), and only once the owner has done these
steps in order:

1. Create the GitHub environment the publishing job runs in, usable from `main` only. In the
   repository's Settings, Environments: New environment `npm-publish`; under "Deployment branches
   and tags" choose "Selected branches and tags" and add the branch `main`. Or:

   ```sh
   gh api -X PUT repos/meysam81/prune/environments/npm-publish \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/meysam81/prune/environments/npm-publish/deployment-branch-policies \
     -f name=main -f type=branch
   ```

   No secret goes in it; it exists so that npm can tell that one job from every other. Do this
   before the first release with the switch on: GitHub creates a missing environment on first
   use, without the branch rule.

2. npm sets up tokenless publishing only for a package that exists. Publish a placeholder once,
   from any empty directory, signed in to npm as a member of the `prune-day` organisation:

   ```sh
   printf '%s\n' '{"name":"@prune-day/mcp","version":"0.0.0","description":"Placeholder. The first release follows.","license":"AGPL-3.0-only"}' >package.json
   npm publish --access public
   npm deprecate @prune-day/mcp@0.0.0 "Placeholder. Use the latest release."
   ```

3. On npmjs.com, in the package's Settings, add a Trusted Publisher: GitHub Actions, repository
   `meysam81/prune`, workflow filename `ci.yml`, environment `npm-publish`, and under "Allowed
   actions" tick `npm publish`: the workflow publishes directly, which npm does not allow unless
   it is ticked. A publisher cannot be changed once it is made, only deleted and made again.
   npm checks the calling workflow's name, which is why it is `ci.yml` and not
   `mcp-release.yml`; the environment is what narrows it to the one publishing job. Do this
   shortly before the release: npm's documentation says a publisher that has not published
   within two days expires.
4. `gh variable set MCP_PUBLISH --body true`. It is the kill switch: unset or anything but
   `true` and a release publishes none of the three.

The site shows its `/agents/` page only when the npm registry has the release's version and sync
is on, and the bundle is attached before the package is published, so the page never links to a
missing file. A release whose publish failed, or one made with the switch off, deploys a site
without that page. Re-run a failed publish before the next release: npm refuses a version lower
than the newest one, the build's files are kept for seven days, and a re-run also redeploys that
release's site. After the first release, install the bundle in Claude Desktop once: nothing in
CI can.

## Self-host

```sh
docker run -p 8080:8080 -v prune:/data ghcr.io/meysam81/prune
```

That runs `:latest`, the newest release. To pin a release, use its tag: `ghcr.io/meysam81/prune:v<version>`.

The default image serves the site and the API on one origin, keeps its state in the `/data` volume (`PRUNE_DB_PATH=/data/prune.db`) and runs as user 65532. The API-only image (`ghcr.io/meysam81/prune:latest-api`, or pinned `:v<version>-api`) is the API alone: `/` answers a JSON 404. The release binaries are API-only too. `prune healthcheck` is the container probe; both images carry it as their `HEALTHCHECK`.

To build the default image behind your own domain, pass the origin the pages should name in their canonical, Open Graph, `robots.txt`, `llms.txt` and sitemap URLs (it affects nothing else):

```sh
docker build --build-arg SITE_URL=https://prune.example.org -t prune .
docker build -f Dockerfile.api -t prune:api .
```

## Roll back the site

The site is built from a release tag, so a rollback redeploys an earlier one. In Actions, open `web-deploy`, choose Run workflow with "Use workflow from" set to `main`, and enter the previous tag, for example `v0.3.1`. The tag must be a published release and its commit must be on `main`. A manual run does not wait for the API: an older site talks to a newer API, which keeps `/api/v1` backward compatible. A rollback lasts until the next release, whose deploy replaces it.

## Verify a release

Each release ships `prune_<version>_linux_amd64` and `prune_<version>_linux_arm64`, `checksums.txt`, its signature bundle `checksums.txt.sigstore.json` and one SPDX SBOM per binary. Download them into one directory, then check the signature on the checksums and the binary against them:

```sh
cosign verify-blob --bundle checksums.txt.sigstore.json \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity https://github.com/meysam81/prune/.github/workflows/release.yml@refs/heads/main \
  --certificate-github-workflow-repository meysam81/prune \
  checksums.txt
sha256sum --ignore-missing -c checksums.txt
```

The build provenance of a binary:

```sh
gh attestation verify prune_<version>_linux_amd64 --repo meysam81/prune
```

The container image is signed keyless too:

```sh
cosign verify ghcr.io/meysam81/prune:v<version> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity https://github.com/meysam81/prune/.github/workflows/ci.yml@refs/heads/main
```

The API-only image is signed the same way, under its own tag: `cosign verify ghcr.io/meysam81/prune:v<version>-api` with the same issuer and identity.

---

If prune keeps your week calm, a [star](https://github.com/meysam81/prune) helps other people find
it. If you want to back the work, you can [sponsor it](https://github.com/sponsors/meysam81).
