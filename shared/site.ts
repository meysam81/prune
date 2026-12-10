export const SITE = {
  name: "prune",
  source: "https://github.com/meysam81/prune",
  tagline: "A calm kanban board for your own tasks. Everything stays in your browser.",
  license: "https://www.gnu.org/licenses/agpl-3.0.html",
  /** The README's self-host command (shared/site.test.ts keeps the two in step). */
  dockerRun: "docker run -p 8080:8080 -v prune:/data ghcr.io/meysam81/prune",
} as const;
