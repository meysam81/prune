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

# Filled in by the release pipeline task.
release-check:
    @echo "release-check: not yet defined" && exit 1
