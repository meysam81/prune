// Package server builds the HTTP handler: the /api/v1 router and its
// middleware, /readyz, and the loopback-only /healthz and /metrics.
package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/meysam81/x/chimux"

	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
)

// Deps is what the handler serves from.
type Deps struct {
	Log *logger.Logger
	// Version is bare: 0.1.0, never v0.1.0.
	Version string
	// Digest is the hex SHA-256 of the running executable.
	Digest string
}

// RouteFunc mounts routes on the /api/v1 sub-router, which already carries
// the default body cap and the JSON 404 and 405. Route middleware goes
// through With or Group, never Use: chi panics on Use once a route exists.
type RouteFunc func(api chi.Router)

// VersionResponse is the body of GET /api/v1/version.
type VersionResponse struct {
	Version string `json:"version"`
}

// ReadyResponse is the body of GET /readyz. The updater tells the new build
// from the old one by its digest.
type ReadyResponse struct {
	Version string `json:"version"`
	Digest  string `json:"digest"`
}

// NewHandler builds the HTTP handler. Every response carries the security
// headers, an unknown method gets 405 before the router (and its metrics)
// sees it, and /healthz and /metrics answer only direct loopback callers.
func NewHandler(d Deps, mounts ...RouteFunc) http.Handler {
	r := chimux.NewChi(
		// No access log: HAProxy's is the record, and chimux's would carry the
		// User-Agent and the peer address. The app logs errors and lifecycle
		// only. Exception: chi's Recoverer, which chimux installs, still prints
		// a panic's stack to stderr unstructured; track D replaces it.
		chimux.WithLogger(d.Log),
		chimux.WithMetrics(),
		chimux.WithHealthz(),
		// RealIP would copy a header the client controls into RemoteAddr:
		// keep the TCP peer.
		chimux.WithDisableRealIP(),
	)
	r.NotFound(notFound)
	r.MethodNotAllowed(methodNotAllowed)
	r.Get("/readyz", readyz(ReadyResponse{Version: d.Version, Digest: d.Digest}))
	r.Route("/api/v1", func(api chi.Router) {
		api.Use(defaultBodyLimit)
		api.NotFound(notFound)
		api.MethodNotAllowed(methodNotAllowed)
		api.Get("/version", version(VersionResponse{Version: d.Version}))
		for _, mount := range mounts {
			mount(api)
		}
	})
	return securityHeaders(knownMethodsOnly(loopbackOnly(r)))
}

func notFound(w http.ResponseWriter, _ *http.Request) { httperr.NotFound(w) }

func methodNotAllowed(w http.ResponseWriter, _ *http.Request) { httperr.MethodNotAllowed(w) }

func readyz(body ReadyResponse) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		httperr.WriteJSON(w, http.StatusOK, body)
	}
}

func version(body VersionResponse) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		httperr.WriteJSON(w, http.StatusOK, body)
	}
}
