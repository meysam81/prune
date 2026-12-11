<p align="center">
  <img src="public/favicon.svg" alt="" width="96" height="96">
</p>

<h1 align="center">prune</h1>

<p align="center">
  <strong>A free personal kanban board with no account: your tasks stay in your browser, and you can sync them between your devices with end-to-end encryption.</strong>
</p>

<p align="center">
  <a href="https://github.com/meysam81/prune/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/meysam81/prune/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white&style=flat-square"></a>
  <a href="https://github.com/meysam81/prune/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/meysam81/prune?label=release&logo=github&style=flat-square"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/meysam81/prune?style=flat-square"></a>
  <a href="https://developer.mend.io/github/meysam81/prune"><img alt="Renovate" src="https://img.shields.io/badge/renovate-enabled-1f8b4c?logo=renovatebot&logoColor=white&style=flat-square"></a>
  <br>
  <a href="https://prune.day"><img alt="prune.day" src="https://img.shields.io/website?url=https%3A%2F%2Fprune.day&label=prune.day&style=flat-square"></a>
  <a href="go.mod"><img alt="Go version" src="https://img.shields.io/github/go-mod/go-version/meysam81/prune?logo=go&logoColor=white&style=flat-square"></a>
  <a href="#how-the-privacy-claim-holds"><img alt="No account" src="https://img.shields.io/badge/account-none-2ea44f?style=flat-square"></a>
  <a href="#verify-a-release"><img alt="Releases signed with cosign" src="https://img.shields.io/badge/signed-cosign-5b3cc4?logo=sigstore&logoColor=white&style=flat-square"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/meysam81/prune"><img alt="OpenSSF Scorecard" src="https://img.shields.io/ossf-scorecard/github.com/meysam81/prune?label=scorecard&style=flat-square"></a>
</p>

Most task apps want an account and keep your list on their server. prune is a three-column board
(Todo, Doing, Done) that opens in the browser and keeps its tasks there. If you want the same board
on your phone and your laptop, you can turn on sync: the board is encrypted in your browser before
it leaves, so the server stores only ciphertext. This repository is the source of
[prune.day](https://prune.day), and it is all you need to run your own copy.

<p align="center">
  <img src="assets/board.png" alt="The prune board: a task box above three columns, Todo, Doing and Done, each with a few sample tasks and priority labels" width="720">
</p>

<p align="center"><sub>The board on prune.day, with its sample tasks.</sub></p>

## Use it

Open [prune.day](https://prune.day) and start typing. There is nothing to install and no account to
make.

- **Quick add.** Type a task and press Enter. A `p0` to `p5` prefix sets its priority as you type
  (`p1 call the bank`), and `n` jumps to the task box whenever you are not typing in a field.
- **Priorities and due dates.** Priority sorts each column. A due date marks a task as due today or
  overdue, and the board reminds you once a day when it is open. You can also turn that reminder
  into a desktop notification.
- **Projects and notes.** Group tasks into projects, or look at all of them at once. A task can
  carry notes.
- **Three columns.** Drag a card across, or use its menu. The board counts what you finished this
  week, and "Hide done" clears the finished tasks from view.
- **Trash and undo.** A delete can be undone right away, and the trash keeps what you removed until
  you choose "Empty trash…".
- **Your data as a file.** Export the whole board as one file. Importing a file merges it into what
  is already on the board instead of replacing it.
- **Light and dark.** It follows your device's setting.
- **Optional sync.** Keep one board across devices, end-to-end encrypted. No account: a Recovery
  Kit is the only key. If two devices change different tasks, both changes are kept; if both change
  the same task, the newer edit wins.
- **An AI assistant, if you want one.** A local MCP server lets an assistant on your computer read
  and change a synced board, with a read-only mode: see [Connect an assistant](#connect-an-assistant).

## How the privacy claim holds

The claim is that nobody but you can read your tasks. This is what backs it, and where to check.

**Without sync**, tasks live in your browser and are not sent anywhere. Clearing the site's data
deletes them, so export a copy now and then.

**With sync**, the browser does the cryptography ([`src/sync/crypto/`](src/sync/crypto)):

- The Recovery Kit is a 128-bit random code (28 characters, the last two a check). The board id,
  the signing key and the encryption key are all derived from it with HKDF-SHA-256.
- The board is encrypted with AES-256-GCM and padded to a power of two, from 4 KiB up to the
  512 KiB limit, so its exact size is not visible.
- Every request is signed with an Ed25519 key derived from the kit. The server keeps only the
  public key. Creating a board costs a small proof of work.
- Two devices merge record by record ([`merge-sync.ts`](src/board/lib/merge-sync.ts)): the later
  edit of a task wins, and tasks changed on only one device are kept.

**The server** ([`internal/`](internal), started with `prune server`, SQLite) stores, for each
board, an id, a public key, one ciphertext envelope, a version number and two dates. It cannot read
your tasks. It can see request metadata: the IP address, the time and the padded size of each
request, and that requests with the same board id belong together. The API is described in
[docs/operating.md](docs/operating.md#sync-api).

The official site also counts visits, without cookies and without sending what you type. The
[privacy page](https://prune.day/privacy/) lists exactly what the site and the server see. A copy
you build yourself has no analytics unless you turn them on.

## Run your own copy

```sh
docker run -p 8080:8080 -v prune:/data ghcr.io/meysam81/prune
```

Then open <http://localhost:8080>. The default image serves the site and the API from one origin,
so sync works against your own server. It keeps its state, a SQLite file, in the `/data` volume and
runs as user 65532.

`:latest` is the newest release. To pin one, use its tag: `ghcr.io/meysam81/prune:v<version>`.
`ghcr.io/meysam81/prune:latest-api` is the API alone (`/` answers a JSON 404), and the release
binaries are API-only too.

A few variables you may want, all read by `prune server`. The full list, with the build-time
settings for the site, is in [docs/operating.md](docs/operating.md#environment).

| Variable                | Meaning                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PRUNE_TRUSTED_PROXIES` | CIDRs of the reverse proxies in front of the server. Without it, every user behind a proxy shares one rate limit. |
| `PRUNE_WEB_ORIGIN`      | The site's origin when it is served elsewhere than the API. Turns CORS on for it.                                 |
| `PRUNE_MAX_BOARDS`      | Most boards the instance stores. Default `2000`.                                                                  |
| `PRUNE_LOG_LEVEL`       | `debug`, `info`, `warn`, `error` or `critical`. Default `info`.                                                   |

To build the image for your own domain, see [Docker images](docs/operating.md#docker-images).

## Connect an assistant

`mcp/` is a local [MCP](https://modelcontextprotocol.io) server: an AI assistant on your own
computer reads and changes a synced board through it, with your Recovery Kit. Its tools list and
read tasks and projects, and add, change, move, delete and restore them. It cannot create or delete
a board, empty the trash or change the kit. It is one more device on your board, so the sync server
still stores only ciphertext. Your assistant's provider does see the tasks it reads: read
[what to know first](mcp/README.md#what-to-know-first) before you connect one.

**It is not published yet.** The npm package
[`@prune-day/mcp`](https://www.npmjs.com/package/@prune-day/mcp) holds only a placeholder, no
release has pushed a real version to it, and the setup page `prune.day/agents/` does not
answer yet. The command below is the one a published release will run; until then `npx` cannot
fetch it.

<!-- x-release-please-start-version -->

```sh
PRUNE_KIT="your Recovery Kit" npx -y @prune-day/mcp@0.4.0
```

<!-- x-release-please-end -->

What works today is building it from this repository. It needs Node.js 22 or newer, and
[Bun](https://bun.sh) to build:

```sh
bun install --frozen-lockfile
bun run build:mcp
PRUNE_KIT="your Recovery Kit" node mcp/dist/prune-mcp.js
```

That is a stdio server: point your MCP client at the `node` command above.

| Variable          | Meaning                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `PRUNE_KIT`       | The Recovery Kit. Read once, then removed from the process's environment. Never an argument. |
| `PRUNE_KIT_FILE`  | Instead of `PRUNE_KIT`: the path of a file holding the kit. Set exactly one of the two.      |
| `PRUNE_API_URL`   | The sync API's origin. Default `https://api.prune.day`; set it for a copy you host.          |
| `PRUNE_READ_ONLY` | Any value but `0` or `false` (or empty): the tools that change the board are not offered.    |

## Verify a release

Each release ships `prune_<version>_linux_amd64` and `prune_<version>_linux_arm64`, `checksums.txt`,
its signature bundle `checksums.txt.sigstore.json` and one SPDX SBOM per binary. Download them into
one directory, then check the signature on the checksums and the binary against them:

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

The API-only image is signed the same way, under its own tag (`:v<version>-api`), with the same
issuer and identity.

## Contributing, operating and security

Bug reports and fixes are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) covers building and testing
locally. [docs/operating.md](docs/operating.md) is the operator's reference: every environment
variable, the sync API, health probes, the launch and publishing steps, and how to roll back the
site. Please report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

[AGPL-3.0](LICENSE).

---

If prune keeps your week calm, a [star](https://github.com/meysam81/prune) helps other people find
it. If you want to back the work, you can [sponsor it](https://github.com/sponsors/meysam81).
