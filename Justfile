default:
    @just --list

# Install dependencies.
deps:
    bun install

# Everything CI runs, except the build.
check:
    bun run typecheck
    bun run lint
    bun run check:tokens
    bun run test

# Build the site and run the browser tests.
e2e:
    SITE_URL=http://localhost:4321 bun run build && bun run test:e2e

sec-secrets:
    gitleaks git --no-banner --redact
