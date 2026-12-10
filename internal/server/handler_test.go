package server

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/goccy/go-json"
	"github.com/rs/zerolog"

	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
)

const testVersion = "0.1.0"

var testDigest = strings.Repeat("0f", 32)

func newTestHandler(mounts ...RouteFunc) http.Handler {
	return NewHandler(Deps{Log: logger.NopPtr(), Version: testVersion, Digest: testDigest}, mounts...)
}

func serve(h http.Handler, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// assertError checks the JSON error body; a plain-text or HTML default from
// the router fails it.
func assertError(t *testing.T, rec *httptest.ResponseRecorder, status int, code httperr.Code) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d; body %q", rec.Code, status, rec.Body)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("content-type = %q, want application/json; body %q", ct, rec.Body)
	}
	var body httperr.Body
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q: %v", rec.Body, err)
	}
	if body.Code != code {
		t.Fatalf("code = %q, want %q", body.Code, code)
	}
}

func TestVersion(t *testing.T) {
	rec := serve(newTestHandler(), httptest.NewRequest(http.MethodGet, "/api/v1/version", http.NoBody))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d; body %q", rec.Code, rec.Body)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("content-type = %q", ct)
	}
	if got := strings.TrimSpace(rec.Body.String()); got != `{"version":"0.1.0"}` {
		t.Fatalf("body = %s", got)
	}
}

// The updater parses "digest":"<64 hex>" out of the raw body, so the field
// order and spelling are the contract, not just the decoded values.
func TestReadyzDigestContract(t *testing.T) {
	rec := serve(newTestHandler(), httptest.NewRequest(http.MethodGet, "/readyz", http.NoBody))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d; body %q", rec.Code, rec.Body)
	}
	want := regexp.MustCompile(`^\{"version":"0\.1\.0","digest":"[0-9a-f]{64}"\}\n?$`)
	if !want.Match(rec.Body.Bytes()) {
		t.Fatalf("body = %q", rec.Body)
	}
}

// Unknown paths and wrong methods get the JSON error body, never the
// router's plain-text 404 or empty 405.
func TestUnknownAndWrongMethod(t *testing.T) {
	tests := []struct {
		method, target string
		status         int
		code           httperr.Code
	}{
		{http.MethodGet, "/nope", http.StatusNotFound, httperr.CodeNotFound},
		{http.MethodGet, "/api/v1/nope", http.StatusNotFound, httperr.CodeNotFound},
		{http.MethodGet, "/api/v1", http.StatusNotFound, httperr.CodeNotFound},
		{http.MethodPost, "/api/v1/version", http.StatusMethodNotAllowed, httperr.CodeMethodNotAllowed},
		{http.MethodPost, "/readyz", http.StatusMethodNotAllowed, httperr.CodeMethodNotAllowed},
		{"BREW", "/api/v1/version", http.StatusMethodNotAllowed, httperr.CodeMethodNotAllowed},
	}
	h := newTestHandler()
	for _, tt := range tests {
		t.Run(tt.method+" "+tt.target, func(t *testing.T) {
			assertError(t, serve(h, httptest.NewRequest(tt.method, tt.target, http.NoBody)), tt.status, tt.code)
		})
	}
}

// The app writes no access log (HAProxy's is the record), so ordinary
// requests leave no cookie, credential, client IP or User-Agent in the logs.
func TestLogsHoldNoSecrets(t *testing.T) {
	var buf bytes.Buffer
	log := zerolog.New(&buf)
	h := NewHandler(Deps{Log: &log, Version: testVersion, Digest: testDigest})
	for _, target := range []string{"/api/v1/version", "/api/v1/nope"} {
		req := httptest.NewRequest(http.MethodGet, target, http.NoBody)
		req.Header.Set("Cookie", "__Host-prune_session=SECRET")
		req.Header.Set("X-Forwarded-For", "198.51.100.7")
		req.Header.Set("Authorization", "Bearer SECRET")
		req.Header.Set("User-Agent", "UA-MARKER-7")
		serve(h, req)
	}
	logs := buf.String()
	for _, secret := range []string{"SECRET", "198.51.100.7", "UA-MARKER-7"} {
		if strings.Contains(logs, secret) {
			t.Fatalf("logs hold %q: %s", secret, logs)
		}
	}
	if logs != "" {
		t.Fatalf("requests wrote log lines: %s", logs)
	}
}

// The router keeps the TCP peer in RemoteAddr: no client-controlled header
// (RealIP's X-Forwarded-For, X-Real-IP, True-Client-IP) may replace it, or
// every per-address limit becomes spoofable.
func TestRemoteAddrIsThePeer(t *testing.T) {
	var got string
	h := newTestHandler(func(api chi.Router) {
		api.Get("/peer", func(_ http.ResponseWriter, r *http.Request) { got = r.RemoteAddr })
	})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/peer", http.NoBody)
	req.RemoteAddr = "192.0.2.9:4321"
	for _, k := range []string{"X-Forwarded-For", "X-Real-IP", "True-Client-IP"} {
		req.Header.Set(k, "203.0.113.7")
	}
	serve(h, req)
	if got != "192.0.2.9:4321" {
		t.Fatalf("RemoteAddr = %q, want the peer", got)
	}
}
