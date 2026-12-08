// Package server builds the HTTP handler: the /api/v1 router and its
// middleware, /readyz, and the loopback-only /healthz and /metrics.
package server

import (
	"net/http"
	"strings"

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
	// APIMiddleware, when set, is the first middleware of the /api/v1
	// subtree: it wraps every response there, 404, 405, 413, 500 and
	// preflights included (CORS, spec 6.4).
	APIMiddleware func(http.Handler) http.Handler
	// Web serves the site on every GET and HEAD outside /api (nil: no site).
	Web http.Handler

	// rootRoutes is a test seam: routes registered on the root router.
	rootRoutes func(chi.Router)
}

// RouteFunc mounts routes on the /api/v1 sub-router, which already carries
// APIMiddleware, panic recovery, the query refusal, the default body cap and
// the JSON 404 and 405. Route middleware goes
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
	// A second recoverer wraps everything outside the /api/v1 subtree, whose
	// own recoverer sits inside it (see newRouter).
	return securityHeaders(knownMethodsOnly(loopbackOnly(recoverer(d.Log)(newRouter(d, mounts...)))))
}

// newRouter builds the router. The /api/v1 subtree runs, in order,
// Deps.APIMiddleware, the panic recoverer, the query-string refusal and the
// default body limit, then the routes with the JSON 404 and 405. chi runs a
// sub-router's middleware around its own 404 and 405, so the one chain
// covers every status.
func newRouter(d Deps, mounts ...RouteFunc) chi.Router {
	r := chimux.NewChi(
		// No access log: HAProxy's is the record, and chimux's would carry the
		// User-Agent and the peer address. The app logs errors and lifecycle
		// only.
		chimux.WithLogger(d.Log),
		chimux.WithMetrics(),
		chimux.WithHealthz(),
		// RealIP would copy a header the client controls into RemoteAddr:
		// keep the TCP peer.
		chimux.WithDisableRealIP(),
		// chimux would install chi's Recoverer, which prints the panic's
		// value to stderr. Ours sits inside the subtree and around the whole
		// router; installing it here with Use would panic, as chimux has
		// already registered /healthz and /metrics.
		chimux.WithDisableRecoveryMiddleware(),
	)
	r.NotFound(notFound)
	r.MethodNotAllowed(methodNotAllowed)
	ready := readyz(ReadyResponse{Version: d.Version, Digest: d.Digest})
	r.Get("/readyz", ready)
	r.Head("/readyz", ready)
	if d.rootRoutes != nil {
		d.rootRoutes(r)
	}
	r.Route("/api/v1", func(api chi.Router) {
		if d.APIMiddleware != nil {
			api.Use(d.APIMiddleware)
		}
		api.Use(recoverer(d.Log), refuseQuery, defaultBodyLimit)
		api.NotFound(notFound)
		api.MethodNotAllowed(methodNotAllowed)
		ver := version(VersionResponse{Version: d.Version})
		api.Get("/version", ver)
		api.Head("/version", ver)
		for _, mount := range mounts {
			mount(api)
		}
	})
	// Everything under /api that is not /api/v1 is a JSON 404, never the
	// site; the /api/v1 subtree wins for its own prefix.
	r.HandleFunc("/api", notFound)
	r.HandleFunc("/api/*", notFound)
	if d.Web != nil {
		r.Method(http.MethodGet, "/*", d.Web)
		r.Method(http.MethodHead, "/*", d.Web)
	}
	return r
}

func notFound(w http.ResponseWriter, _ *http.Request) { httperr.NotFound(w) }

func methodNotAllowed(w http.ResponseWriter, r *http.Request) {
	if allow := allowHeader(r); allow != "" {
		w.Header().Set("Allow", allow)
	}
	httperr.MethodNotAllowed(w)
}

// allowHeader lists the methods the router has a route for at r's path. chi
// hands a custom 405 handler no method list, so it asks the router.
func allowHeader(r *http.Request) string {
	rctx := chi.RouteContext(r.Context())
	if rctx == nil || rctx.Routes == nil {
		return ""
	}
	var allowed []string
	for _, m := range []string{http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut,
		http.MethodPatch, http.MethodDelete, http.MethodOptions} {
		if rctx.Routes.Match(chi.NewRouteContext(), m, r.URL.Path) {
			allowed = append(allowed, m)
		}
	}
	return strings.Join(allowed, ", ")
}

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
