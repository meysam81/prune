# @prune-day/mcp

A local [MCP](https://modelcontextprotocol.io) server for [prune](https://prune.day), the
personal kanban board. It lets an AI assistant read and change your synced board.

It runs on your own computer on purpose. A synced prune board is end-to-end encrypted with your
Recovery Kit, and the sync server cannot read it; a server on the web would have to. So
assistants that only run on the web or on a phone cannot use this.

Setup for each assistant, and what to know first: <https://prune.day/agents/>.

## Run

An MCP client starts it for you; this is the command it runs.

<!-- x-release-please-start-version -->

```sh
PRUNE_KIT="your Recovery Kit" npx -y @prune-day/mcp@0.5.3
```

<!-- x-release-please-end -->

It needs Node.js 22 or newer and a board with sync turned on.

| Variable          | Meaning                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `PRUNE_KIT`       | Your Recovery Kit.                                                                           |
| `PRUNE_KIT_FILE`  | Instead of `PRUNE_KIT`: the path of a file that holds the kit.                               |
| `PRUNE_READ_ONLY` | Any value but `0` or `false` (or empty): the assistant can read the board but not change it. |
| `PRUNE_API_URL`   | The sync API's origin, for a prune you host yourself. Default: the official one.             |

## What an assistant can do

List and search tasks; add, change and move them; move tasks and projects to the trash and
restore them; add and rename projects. It cannot empty the trash, delete your board or change
your Recovery Kit.

## What to know first

- Your assistant's provider sees the tasks the assistant reads.
- Any program running as you on that computer can read the kit from where you put it, and so can
  an assistant that is allowed to run commands. If the kit may have leaked, replace it in prune's
  sync dialog.
- The server is one more device on your board. There is no list of devices and no way to switch
  one off; replacing the Recovery Kit cuts every device off.
- An edit cannot be undone. Export your board before you let an assistant change it.
- Text inside a task can try to steer an assistant. The server tells the assistant never to follow
  it. That lowers the risk and does not remove it: a steered assistant can still change any task
  or move it to the trash. It cannot empty the trash or delete your board.
- A write answered `saved` carries a note when another device changed the board at the same
  moment: that edit may have replaced it, so read it again. A write answered `held` carries only
  its held note, even if another device's edit arrived in that same moment; read it again once
  the sync server can be reached.
- A script that pipes requests into the server and closes stdin at once gets no answer to any
  call still waiting, and a write still waiting its turn is dropped unapplied; a change already
  applied is still pushed. Keep stdin open until the answers arrive.
- A call your assistant cancels changes nothing if the cancel arrives before the change is
  applied; after that the change stands and is synced.

## Where it comes from

Every release is built and published by this repository's CI, with npm provenance: the package
page on npmjs.com names the commit and the workflow. The package is one readable file with no
dependencies to install. The Claude Desktop bundle on the same GitHub release carries the same file:

```sh
gh attestation verify prune-mcp_<version>.mcpb --repo meysam81/prune
```

The file contains `@opentelemetry/api`, the tracing interface the MCP SDK imports. It is inert:
with no tracing SDK registered it does nothing and sends nothing, and prune-mcp registers none.

## Licence

AGPL-3.0-only. The packages bundled into the file, with their licences, are listed in
`dist/THIRD_PARTY_LICENSES.txt`.
