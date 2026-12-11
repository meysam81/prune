pkgs := "./cmd/... ./internal/..."

default:
    @just --list

# Install dependencies.
deps:
    bun install

# Everything CI runs, except the build.
check: lint test
    bun run typecheck
    bun run lint
    bun run check:tokens
    bun run test

# Build the site and run the browser tests.
e2e:
    SITE_URL=http://localhost:4321 bun run build && bun run test:e2e

# The real browser client against the real API (builds both, starts both, stops both).
e2e-sync:
    scripts/e2e-sync.sh

# The built MCP server over stdio against the real API (builds both, starts and stops the API).
e2e-mcp:
    scripts/e2e-mcp.sh

sec-secrets:
    gitleaks git --no-banner --redact

# Run Go tests with the race detector (needs cgo).
test:
    CGO_ENABLED=1 go test -race -count=1 {{pkgs}}

# The whole tree on the pure-Go SQLite driver the release ships.
test-nocgo:
    CGO_ENABLED=0 go test -count=1 {{pkgs}}

lint:
    golangci-lint run {{pkgs}}

build:
    go build -trimpath -o prune ./cmd/prune

sec-vuln:
    govulncheck {{pkgs}}

# Build the fullstack image (the site embedded behind the web tag).
image:
    docker build -t prune:local .

# Build the API-only image.
image-api:
    docker build -f Dockerfile.api -t prune:local-api .

# Build both images and run the smoke script against each.
smoke: image image-api
    scripts/smoke-image.sh prune:local full
    scripts/smoke-image.sh prune:local-api api

# Snapshot-build the release binaries and check the host's one the way a release is checked.
release-check:
    #!/usr/bin/env bash
    set -euo pipefail
    goreleaser release --snapshot --clean --skip=sign
    stage=$(mktemp -d)
    trap 'rm -rf "$stage"' EXIT
    scripts/stage-release-assets.sh .goreleaser-dist "$stage"
    scripts/check-release-binary.sh "$stage"
