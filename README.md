# prune

A personal kanban board. It is a static Astro site with a single Vue island, hosted on GitHub Pages. Tasks live in the browser; nothing is sent to a server.

## Develop

```sh
nix develop
bun install
just check   # typecheck, lint, token check, unit tests
just e2e     # build, then the Playwright tests
```

## Environment

| Variable   | Used by | Meaning                                                                                                                                                                                   |
| ---------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_URL` | build   | Public origin, `https://<host>`. Required for `bun run build`. `http://localhost` or `http://127.0.0.1` is accepted for local builds. Dev and preview default to `http://localhost:4321`. |
