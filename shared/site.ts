export const SITE = {
  name: "prune",
  source: "https://github.com/meysam81/prune",
  sponsor: "https://github.com/sponsors/meysam81",
  /** The official sync API: what the `@prune-day/mcp` package talks to unless told otherwise. */
  api: "https://api.prune.day",
  /** The board page's description: true in every build (with sync, a board leaves the browser). */
  tagline: "A calm kanban board for your own tasks.",
  license: "https://www.gnu.org/licenses/agpl-3.0.html",
  /** The README's self-host command (shared/site.test.ts keeps the two in step). */
  dockerRun: "docker run -p 8080:8080 -v prune:/data ghcr.io/meysam81/prune",
} as const;
