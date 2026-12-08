# syntax=docker/dockerfile:1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e

# Keep the golang tag equal to the go line in go.mod. The builder runs on the
# build host's platform and cross-compiles for the target: no emulation for
# arm64.
FROM --platform=$BUILDPLATFORM golang:1.27.4@sha256:6c84d962396dfb090cedb41e7ec9e9f979888641bb159a317a2bcb11c4f99bd5 AS builder

ARG VERSION=dev
ARG TARGETOS TARGETARCH

WORKDIR /app

ENV CGO_ENABLED=0

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY . .

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
      -ldflags="-s -w -X main.version=${VERSION}" \
      -o /out/prune ./cmd/prune

# scratch: the static binary and the CA bundle, nothing else. A numeric
# non-root user needs no /etc/passwd. A container needs a non-loopback bind;
# the host binary keeps its loopback default.
FROM scratch AS final

ENV PRUNE_LISTEN=0.0.0.0:8080

COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /out/prune /usr/local/bin/prune

USER 65532:65532
EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/prune"]
CMD ["server"]
