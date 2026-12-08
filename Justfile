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

sec-secrets:
    gitleaks git --no-banner --redact

# Run Go tests with the race detector (needs cgo).
test:
    CGO_ENABLED=1 go test -race -count=1 {{pkgs}}

lint:
    golangci-lint run {{pkgs}}

build:
    go build -trimpath -o prune ./cmd/prune

sec-vuln:
    govulncheck {{pkgs}}

# Snapshot-build the release binaries and check the host's one the way a release is checked.
release-check:
    #!/usr/bin/env bash
    set -euo pipefail
    goreleaser release --snapshot --clean --skip=sign
    stage=$(mktemp -d)
    trap 'rm -rf "$stage"' EXIT
    # GoReleaser uploads raw binaries under their asset names but keeps them
    # in per-target directories; lay them out as a downloaded release.
    jq -r '.[] | select(.type == "Binary" and (.name | startswith("prune_"))) | "\(.path) \(.name)"' \
        .goreleaser-dist/artifacts.json | while read -r path name; do cp "$path" "$stage/$name"; done
    cp .goreleaser-dist/checksums.txt "$stage/"
    scripts/check-release-binary.sh "$stage"
