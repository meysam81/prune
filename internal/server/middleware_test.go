package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/meysam81/prune/internal/httperr"
)

const (
	loopbackAddr = "127.0.0.1:1"
	remoteAddr   = "203.0.113.9:1"
)

func probeRequest(target, remote string, header ...string) *http.Request {
	req := httptest.NewRequest(http.MethodGet, target, http.NoBody)
	req.RemoteAddr = remote
	for _, h := range header {
		req.Header[http.CanonicalHeaderKey(h)] = []string{"198.51.100.7"}
	}
	return req
}

// Probes reached through proxy-shaped requests (a cleaned or escaped path,
// a proxy header, a remote peer) must be the JSON 404.
func TestLoopbackOnly(t *testing.T) {
	type tc struct {
		name   string
		req    *http.Request
		status int
	}
	var tests []tc
	for _, p := range []string{"/healthz", "/metrics"} {
		tests = append(tests,
			tc{p + " loopback", probeRequest(p, loopbackAddr), http.StatusOK},
			tc{p + " loopback v6", probeRequest(p, "[::1]:1"), http.StatusOK},
			tc{p + " loopback as IPv4-mapped", probeRequest(p, "[::ffff:127.0.0.1]:1"), http.StatusOK},
			tc{p + " remote as IPv4-mapped", probeRequest(p, "[::ffff:203.0.113.9]:1"), http.StatusNotFound},
			tc{p + " remote", probeRequest(p, remoteAddr), http.StatusNotFound},
			tc{p + " unparsable peer", probeRequest(p, "localhost"), http.StatusNotFound},
		)
		for _, h := range []string{"X-Forwarded-For", "X-Real-IP", "Forwarded", "CF-Connecting-IP", "True-Client-IP",
			"Via", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Forwarded-Port", "X-Client-Ip", "Cf-Ray"} {
			tests = append(tests, tc{p + " loopback with " + h, probeRequest(p, loopbackAddr, h), http.StatusNotFound})
		}
		lower := probeRequest(p, loopbackAddr)
		lower.Header["x-forwarded-for"] = []string{"198.51.100.7"}
		tests = append(tests, tc{p + " loopback with a lower-case x-forwarded-for", lower, http.StatusNotFound})
		empty := probeRequest(p, loopbackAddr)
		empty.Header["X-Forwarded-For"] = []string{""}
		tests = append(tests, tc{p + " loopback with an empty X-Forwarded-For", empty, http.StatusNotFound})
		// Every variant routes to the probe from a direct loopback caller,
		// so the 404 with the header is the guard's, not the router's.
		for _, v := range []string{"//%s", "/%s/", "/./%s", "/api/../%s", "/a%%2Fb/../%s"} {
			target := fmt.Sprintf(v, p[1:])
			tests = append(tests,
				tc{target + " loopback", probeRequest(target, loopbackAddr), http.StatusOK},
				tc{target + " loopback with CF-Connecting-IP", probeRequest(target, loopbackAddr, "CF-Connecting-IP"), http.StatusNotFound},
			)
		}
	}
	tests = append(tests,
		tc{"version through a proxy", probeRequest("/api/v1/version", remoteAddr, "CF-Connecting-IP"), http.StatusOK},
		tc{"readyz through a proxy", probeRequest("/readyz", remoteAddr, "CF-Connecting-IP"), http.StatusOK},
	)

	h := newTestHandler()
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := serve(h, tt.req)
			if tt.status == http.StatusNotFound {
				assertError(t, rec, http.StatusNotFound, httperr.CodeNotFound)
				return
			}
			if rec.Code != tt.status {
				t.Fatalf("status = %d, want %d; body %q", rec.Code, tt.status, rec.Body)
			}
		})
	}
}

func TestSecurityHeaders(t *testing.T) {
	want := map[string]string{
		"X-Content-Type-Options":    "nosniff",
		"Referrer-Policy":           "no-referrer",
		"X-Frame-Options":           "DENY",
		"Content-Security-Policy":   "default-src 'none'; frame-ancestors 'none'",
		"Strict-Transport-Security": "max-age=31536000",
		"Cache-Control":             "no-store",
	}
	tests := []struct {
		name   string
		req    *http.Request
		status int
	}{
		{"version", httptest.NewRequest(http.MethodGet, "/api/v1/version", http.NoBody), http.StatusOK},
		{"readyz", httptest.NewRequest(http.MethodGet, "/readyz", http.NoBody), http.StatusOK},
		{"healthz", probeRequest("/healthz", loopbackAddr), http.StatusOK},
		{"unknown path", httptest.NewRequest(http.MethodGet, "/nope", http.NoBody), http.StatusNotFound},
		{"unknown api path", httptest.NewRequest(http.MethodGet, "/api/v1/nope", http.NoBody), http.StatusNotFound},
		{"wrong method", httptest.NewRequest(http.MethodPost, "/api/v1/version", http.NoBody), http.StatusMethodNotAllowed},
		{"unknown method", httptest.NewRequest("XYZZY-2", "/api/v1/version", http.NoBody), http.StatusMethodNotAllowed},
		{"refused metrics", probeRequest("/metrics", remoteAddr), http.StatusNotFound},
	}
	h := newTestHandler()
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := serve(h, tt.req)
			if rec.Code != tt.status {
				t.Fatalf("status = %d, want %d", rec.Code, tt.status)
			}
			for k, v := range want {
				if got := rec.Header().Get(k); got != v {
					t.Errorf("%s = %q, want %q", k, got, v)
				}
			}
		})
	}
}

// The metrics label requests by method, so an arbitrary method token would
// add series without bound: it must be refused before the router sees it.
func TestUnknownMethodNeverReachesMetrics(t *testing.T) {
	h := newTestHandler()
	rec := serve(h, httptest.NewRequest("XYZZY-1", "/api/v1/version", http.NoBody))
	assertError(t, rec, http.StatusMethodNotAllowed, httperr.CodeMethodNotAllowed)

	metrics := serve(h, probeRequest("/metrics", loopbackAddr))
	if metrics.Code != http.StatusOK {
		t.Fatalf("metrics status = %d", metrics.Code)
	}
	if strings.Contains(metrics.Body.String(), "XYZZY-1") {
		t.Fatal("the metrics exposition holds the unknown method XYZZY-1")
	}
}

// readOutcome records what a body-reading test handler saw.
type readOutcome struct {
	ran  bool
	read int64
	err  error
}

// readBody reads the whole body and answers as D's decoders do: 413 when a
// cap stopped the read.
func readBody(got *readOutcome) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got.ran = true
		got.read, got.err = io.Copy(io.Discard, r.Body)
		var tooLarge *http.MaxBytesError
		switch {
		case errors.As(got.err, &tooLarge):
			httperr.TooLarge(w)
		case got.err != nil:
			httperr.Write(w, http.StatusBadRequest, httperr.CodeInvalid, "unreadable body")
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}
}

// Lying or oversized bodies: Content-Length over the cap, a chunked body over
// the cap, and a route that raises its cap past the default.
func TestBodyLimit(t *testing.T) {
	const raised = 3 << 20
	tests := []struct {
		name    string
		target  string
		size    int
		chunked bool
		status  int
		ran     bool // the handler ran (false: refused on Content-Length)
		capped  bool // the handler's read failed with *http.MaxBytesError
	}{
		{"default cap: at the cap", "/api/v1/echo", DefaultBodyLimit, false, http.StatusNoContent, true, false},
		{"default cap: Content-Length over the cap", "/api/v1/echo", DefaultBodyLimit + 1, false, http.StatusRequestEntityTooLarge, true, true},
		{"default cap: chunked over the cap", "/api/v1/echo", DefaultBodyLimit + 1, true, http.StatusRequestEntityTooLarge, true, true},
		{"raised cap: over the default", "/api/v1/big", DefaultBodyLimit + 1, false, http.StatusNoContent, true, false},
		{"raised cap: chunked over the default", "/api/v1/big", DefaultBodyLimit + 1, true, http.StatusNoContent, true, false},
		{"raised cap: 1 MiB", "/api/v1/big", 1 << 20, false, http.StatusNoContent, true, false},
		{"raised cap: Content-Length over the cap", "/api/v1/big", raised + 1, false, http.StatusRequestEntityTooLarge, false, false},
		{"raised cap: chunked over the cap", "/api/v1/big", raised + 1, true, http.StatusRequestEntityTooLarge, true, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var echo, big readOutcome
			h := newTestHandler(
				func(api chi.Router) { api.Post("/echo", readBody(&echo)) },
				func(api chi.Router) { api.With(BodyLimit(raised)).Post("/big", readBody(&big)) },
			)
			var body io.Reader = bytes.NewReader(make([]byte, tt.size))
			if tt.chunked {
				body = struct{ io.Reader }{body} // hides the length: ContentLength -1
			}
			req := httptest.NewRequest(http.MethodPost, tt.target, body)
			if tt.chunked != (req.ContentLength == -1) {
				t.Fatalf("ContentLength = %d, chunked %v", req.ContentLength, tt.chunked)
			}
			rec := serve(h, req)

			if tt.status == http.StatusRequestEntityTooLarge {
				assertError(t, rec, tt.status, httperr.CodeTooLarge)
			} else if rec.Code != tt.status {
				t.Fatalf("status = %d, want %d; body %q", rec.Code, tt.status, rec.Body)
			}
			got := echo
			if tt.target == "/api/v1/big" {
				got = big
			}
			if got.ran != tt.ran {
				t.Fatalf("handler ran = %v, want %v", got.ran, tt.ran)
			}
			var tooLarge *http.MaxBytesError
			if capped := errors.As(got.err, &tooLarge); capped != tt.capped {
				t.Fatalf("read error = %v, want a *http.MaxBytesError: %v", got.err, tt.capped)
			}
			if tt.status == http.StatusNoContent && got.read != int64(tt.size) {
				t.Fatalf("read %d bytes, want %d", got.read, tt.size)
			}
		})
	}
}

func TestProxiedIgnoresUnrelatedHeaders(t *testing.T) {
	h := http.Header{}
	for _, k := range []string{"X-Request-Id", "Cache-Control", "X-Frame-Options", "Accept", "User-Agent"} {
		h.Set(k, "v")
	}
	if proxied(h) {
		t.Fatal("unrelated headers tripped proxied")
	}
	for _, k := range []string{"Via", "Forwarded", "X-Forwarded-Host", "X-Real-Ip", "Cf-Ray", "True-Client-Ip", "X-Client-Ip"} {
		if !proxied(http.Header{k: {"v"}}) {
			t.Fatalf("%s did not trip proxied", k)
		}
	}
}
