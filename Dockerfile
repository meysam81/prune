# syntax=docker/dockerfile:1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e

# Keep equal to .bun-version.
ARG BUN_VERSION=1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d

# Build tools run on the build host, never emulated for the target.
FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS bun

# Fullstack image: the site is built here and embedded in the binary behind the
# web build tag, so one origin serves the site and the API. node is the
# toolchain Astro resolves against (package.json engines); bun drives it.
FROM --platform=$BUILDPLATFORM node:24-slim@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205 AS web

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

COPY astro.config.ts tsconfig.json ./
COPY src src
COPY public public
COPY shared shared

# SITE_URL is baked into the canonical, Open Graph and sitemap URLs only. A
# self-hoster behind a domain builds with --build-arg SITE_URL=https://their.host.
ARG SITE_URL=http://localhost:8080
ENV PUBLIC_API_URL=same-origin \
    SITE_URL=${SITE_URL}
RUN bun run build

# Keep the golang tag equal to the go line in go.mod. The builder runs on the
# build host's platform and cross-compiles for the target: no emulation for
# arm64.
FROM --platform=$BUILDPLATFORM golang:1.27.5@sha256:6db9523eb7ed8157357b9730693b4f860d7b087b22b3beda68c31f222a90f3c4 AS builder

ARG VERSION=dev
ARG TARGETOS TARGETARCH

WORKDIR /app

ENV CGO_ENABLED=0

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY . .
COPY --from=web /app/dist ./internal/web/dist

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -tags web \
      -ldflags="-s -w -X main.version=${VERSION}" \
      -o /out/prune ./cmd/prune

# The state directory, created here because scratch has no shell.
RUN mkdir /out/data

# scratch: the static binary and the CA bundle, nothing else. A numeric
# non-root user needs no /etc/passwd. A container needs a non-loopback bind;
# the host binary keeps its loopback default.
FROM scratch AS final

ENV PRUNE_LISTEN=0.0.0.0:8080 \
    PRUNE_DB_PATH=/data/prune.db

COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /out/prune /usr/local/bin/prune
COPY --from=builder --chown=65532:65532 /out/data /data

USER 65532:65532
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["/usr/local/bin/prune", "healthcheck"]

ENTRYPOINT ["/usr/local/bin/prune"]
CMD ["server"]
