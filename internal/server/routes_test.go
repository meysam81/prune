package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/meysam81/prune/internal/logger"
)

// publicByName are the root routes that answer any peer.
func publicByName(web bool) map[string]bool {
	m := map[string]bool{"/readyz": true}
	if web {
		m["/api"], m["/api/*"], m["/*"] = true, true, true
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
			rec := serve(h, remoteRequest(method, target, remoteAddr))
			if rec.Code == http.StatusNotFound && route != "/api" && route != "/api/*" {
				t.Errorf("%s %s: public route answered 404 to a remote peer", method, route)
			}
			return nil
		}
		if route != "/healthz" && route != "/metrics" {
			t.Errorf("%s %s is neither public by name nor guarded: classify it", method, route)
			return nil
		}
		if rec := serve(h, remoteRequest(method, target, remoteAddr)); rec.Code != http.StatusNotFound {
			t.Errorf("%s %s: remote peer got %d, want 404", method, route, rec.Code)
		}
		if rec := serve(h, remoteRequest(method, target, loopbackAddr)); rec.Code == http.StatusNotFound {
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
