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

| Variable         | Used by | Meaning                                                                                                                                                                                   |
| ---------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_URL`       | build   | Public origin, `https://<host>`. Required for `bun run build`. `http://localhost` or `http://127.0.0.1` is accepted for local builds. Dev and preview default to `http://localhost:4321`. |
| `PUBLIC_API_URL` | build   | Sync API: an absolute `https://<host>` origin (or `http://localhost` / `http://127.0.0.1` with any port), the literal `same-origin`, or unset/empty to keep sync off. Read from the process environment only (`.env` files are ignored). An origin is added to the CSP `connect-src`. |

## Launch

The site deploys to GitHub Pages from `main`, and only once the owner has done these steps in order:

1. Buy a domain.
2. In the repository's Settings → Pages, add the domain and verify it with the TXT record Pages shows.
3. At the DNS provider, add these records, not proxied:
   - apex `A`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - apex `AAAA`: `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153`
   - `www` `CNAME`: `<owner>.github.io`
4. Set the custom domain in Settings → Pages, and turn on "Enforce HTTPS" once the certificate is issued.
5. `gh variable set SITE_URL --body https://<domain>`
6. `gh variable set PAGES_DEPLOY --body true`. The next push to `main` deploys.

The deploy comes from Actions, so a `CNAME` file in the repository has no effect: the domain is set in Settings → Pages.
