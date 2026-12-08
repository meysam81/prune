package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
)

// publicByName are the root routes that answer any peer.
func publicByName(web bool) map[string]bool {
	m := map[string]bool{"/readyz": true, "/api": true, "/api/*": true}
	if web {
		m["/*"] = true
	}
	return m
}

// walkRoutes is the tripwire for a new root endpoint: every route outside
// /api/v1 is either public by name or answers only a direct loopback caller.
func walkRoutes(t *testing.T, d Deps) {
	t.Helper()
	r := newRouter(d)
	h := securityHeaders(knownMethodsOnly(loopbackOnly(r)))
	public := publicByName(d.Web != nil)
	seen := map[string]bool{}
	err := chi.Walk(r, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if strings.HasPrefix(route, "/api/v1/") || route == "/api/v1" {
			return nil
		}
		seen[route] = true
		target := strings.ReplaceAll(route, "*", "x")
		if public[route] {
			rec := serve(h, remoteRequest(concrete(method), target, remoteAddr))
			if rec.Code == http.StatusNotFound && route == "/readyz" {
				t.Errorf("%s %s: public route answered 404 to a remote peer", method, route)
			}
			return nil
		}
		if route != "/healthz" && route != "/metrics" {
			t.Errorf("%s %s is neither public by name nor guarded: classify it", method, route)
			return nil
		}
		if rec := serve(h, remoteRequest(concrete(method), target, remoteAddr)); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s: remote peer got %d, want 404", method, route, rec.Code)
		}
		if rec := serve(h, remoteRequest(concrete(method), target, loopbackAddr)); rec.Code == http.StatusNotFound {
			t.Errorf("%s %s: loopback peer got 404", method, route)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"/readyz", "/healthz", "/metrics"} {
		if !seen[want] {
			t.Errorf("the walk never reached %s", want)
		}
	}
}

func remoteRequest(method, target, remote string) *http.Request {
	req := httptest.NewRequest(method, target, http.NoBody)
	req.RemoteAddr = remote
	return req
}

func TestEveryRouteOutsideAPIIsGuardedOrPublic(t *testing.T) {
	walkRoutes(t, Deps{Log: logger.NopPtr(), Version: testVersion, Digest: testDigest})
}

// concrete turns chi's catch-all method marker into a real method.
func concrete(method string) string {
	if method == "*" || method == "" {
		return http.MethodGet
	}
	return method
}

func webStub(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
		if _, err := w.Write([]byte("site")); err != nil {
			t.Error(err)
		}
	})
}

func TestRouterWithWebAddsOnlyThePublicRoutes(t *testing.T) {
	walkRoutes(t, Deps{Log: logger.NopPtr(), Version: testVersion, Digest: testDigest, Web: webStub(t)})
}

func TestWebRouting(t *testing.T) {
	h := NewHandler(Deps{Log: logger.NopPtr(), Version: testVersion, Digest: testDigest, Web: webStub(t)})
	rec := serve(h, remoteRequest(http.MethodGet, "/", remoteAddr))
	if rec.Code != 200 || rec.Body.String() != "site" || rec.Header().Get("Content-Security-Policy") != "frame-ancestors 'none'" {
		t.Fatalf("/ = %d %q csp %q", rec.Code, rec.Body, rec.Header().Get("Content-Security-Policy"))
	}
	rec = serve(h, remoteRequest(http.MethodGet, "/api/v1/version", remoteAddr))
	if got := rec.Header().Get("Content-Security-Policy"); got != "default-src 'none'; frame-ancestors 'none'" {
		t.Fatalf("api CSP = %q", got)
	}
	for _, c := range []struct{ method, target string }{
		{http.MethodGet, "/api"}, {http.MethodGet, "/api/nope"}, {http.MethodPost, "/api/nope"}, {http.MethodGet, "/api/"},
	} {
		assertError(t, serve(h, remoteRequest(c.method, c.target, remoteAddr)), 404, httperr.CodeNotFound)
	}
	rec = serve(h, remoteRequest(http.MethodPost, "/", remoteAddr))
	assertError(t, rec, 405, httperr.CodeMethodNotAllowed)
	if rec.Header().Get("Allow") != "GET, HEAD" {
		t.Fatalf("Allow = %q", rec.Header().Get("Allow"))
	}
	assertError(t, serve(h, remoteRequest(http.MethodGet, "/healthz", remoteAddr)), 404, httperr.CodeNotFound)
	assertError(t, serve(newTestHandler(), remoteRequest(http.MethodGet, "/", remoteAddr)), 404, httperr.CodeNotFound)
}
