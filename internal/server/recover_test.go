package server

import (
	"bytes"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/rs/zerolog"

	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
)

const unavailableBody = `{"code":"unavailable","message":"Something went wrong on our side. Try again in a minute."}`

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuf) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func loggedHandler(buf *syncBuf, mounts ...RouteFunc) http.Handler {
	log := zerolog.New(buf)
	return NewHandler(Deps{Log: &log, Version: testVersion, Digest: testDigest}, mounts...)
}

func panicRoute(path string, v any) RouteFunc {
	return func(api chi.Router) {
		api.Get(path, func(http.ResponseWriter, *http.Request) { panic(v) })
	}
}

func TestPanicAnswersJSONAndLogsNoValue(t *testing.T) {
	var buf syncBuf
	h := loggedHandler(&buf, panicRoute("/boom", "secret-token-abc"))
	rec := serve(h, httptest.NewRequest(http.MethodGet, "/api/v1/boom", http.NoBody))
	assertError(t, rec, http.StatusInternalServerError, httperr.CodeUnavailable)
	if got := strings.TrimSpace(rec.Body.String()); got != unavailableBody {
		t.Fatalf("body = %s", got)
	}
	logs := buf.String()
	if !strings.Contains(logs, "panic") || !strings.Contains(logs, `"type":"string"`) {
		t.Fatalf("log lacks the panic and its type: %s", logs)
	}
	if strings.Contains(logs, "secret-token-abc") {
		t.Fatalf("log holds the panic value: %s", logs)
	}
}

func TestPanicAfterHeadersClosesQuietly(t *testing.T) {
	var buf syncBuf
	h := loggedHandler(&buf, func(api chi.Router) {
		api.Get("/half", func(w http.ResponseWriter, _ *http.Request) {
			if _, err := io.WriteString(w, "partial"); err != nil {
				t.Error(err)
			}
			panic("secret-token-abc")
		})
	})
	rec := httptest.NewRecorder()
	func() {
		defer func() {
			if v := recover(); v != http.ErrAbortHandler { //nolint:errorlint // the sentinel is the panic value itself
				t.Fatalf("recovered %v, want http.ErrAbortHandler", v)
			}
		}()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/half", http.NoBody))
	}()
	if rec.Body.String() != "partial" {
		t.Fatalf("body = %q, want only the bytes written before the panic", rec.Body)
	}
	if strings.Contains(buf.String(), "secret-token-abc") {
		t.Fatalf("log holds the panic value: %s", buf.String())
	}
}

func TestAbortHandlerPanicIsNotSwallowed(t *testing.T) {
	h := newTestHandler(panicRoute("/abort", http.ErrAbortHandler))
	defer func() {
		if v := recover(); v != http.ErrAbortHandler { //nolint:errorlint // the sentinel is the panic value itself
			t.Fatalf("recovered %v, want http.ErrAbortHandler", v)
		}
	}()
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/abort", http.NoBody))
	t.Fatal("the abort was swallowed")
}

func TestPanicCountedAsServerError(t *testing.T) {
	h := newTestHandler(panicRoute("/boom", "x"))
	serve(h, httptest.NewRequest(http.MethodGet, "/api/v1/boom", http.NoBody))
	out := serve(h, probeRequest("/metrics", loopbackAddr)).Body.String()
	found := false
	for _, line := range strings.Split(out, "\n") {
		if strings.Contains(line, `path="/api/v1/boom"`) && strings.Contains(line, `status_code="500"`) {
			found = true
		}
	}
	if !found {
		t.Fatalf("no 500 series for /api/v1/boom in:\n%s", out)
	}
}

func TestBackstopRecoversOutsideTheSubtree(t *testing.T) {
	var buf syncBuf
	log := zerolog.New(&buf)
	h := NewHandler(Deps{Log: &log, Version: testVersion, Digest: testDigest, rootRoutes: func(r chi.Router) {
		r.Get("/rootboom", func(http.ResponseWriter, *http.Request) { panic("secret-token-abc") })
	}})
	rec := serve(h, httptest.NewRequest(http.MethodGet, "/rootboom", http.NoBody))
	assertError(t, rec, http.StatusInternalServerError, httperr.CodeUnavailable)
	if strings.Contains(buf.String(), "secret-token-abc") {
		t.Fatalf("log holds the panic value: %s", buf.String())
	}
}

func TestResponseControllerReachesTheConnection(t *testing.T) {
	var got error
	srv := httptest.NewServer(newTestHandler(func(api chi.Router) {
		api.Get("/rc", func(w http.ResponseWriter, _ *http.Request) {
			got = http.NewResponseController(w).SetReadDeadline(time.Now().Add(time.Second))
			w.WriteHeader(http.StatusNoContent)
		})
	}))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/api/v1/rc")
	if err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Fatal(err)
	}
	if got != nil {
		t.Fatalf("SetReadDeadline = %v, want nil", got)
	}
}

func TestAPIMiddlewareWrapsEveryStatus(t *testing.T) {
	mw := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Marker", "1")
			next.ServeHTTP(w, r)
		})
	}
	mounts := []RouteFunc{
		panicRoute("/boom", "x"),
		func(api chi.Router) { api.With(BodyLimit(8)).Post("/small", readBody(&readOutcome{})) },
	}
	h := NewHandler(Deps{Log: logger.NopPtr(), Version: testVersion, Digest: testDigest, APIMiddleware: mw}, mounts...)
	tests := []struct {
		method, target string
		body           string
		status         int
	}{
		{http.MethodGet, "/api/v1/version", "", 200},
		{http.MethodGet, "/api/v1/nope", "", 404},
		{http.MethodDelete, "/api/v1/version", "", 405},
		{http.MethodPost, "/api/v1/small", strings.Repeat("x", 100), 413},
		{http.MethodGet, "/api/v1/boom", "", 500},
		{http.MethodGet, "/api/v1/version?x=1", "", 400},
		{http.MethodOptions, "/api/v1/anything", "", 0},
	}
	for _, tt := range tests {
		t.Run(tt.method+" "+tt.target, func(t *testing.T) {
			rec := serve(h, httptest.NewRequest(tt.method, tt.target, strings.NewReader(tt.body)))
			if tt.status != 0 && rec.Code != tt.status {
				t.Fatalf("status = %d, want %d", rec.Code, tt.status)
			}
			if tt.status == 0 && rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
				t.Fatalf("status = %d, want 404 or 405", rec.Code)
			}
			if rec.Header().Get("X-Marker") != "1" {
				t.Fatalf("X-Marker missing on %d", rec.Code)
			}
		})
	}
	rec := serve(h, httptest.NewRequest(http.MethodGet, "/readyz", http.NoBody))
	if rec.Header().Get("X-Marker") != "" {
		t.Fatal("APIMiddleware ran for /readyz")
	}
	if got := serve(newTestHandler(), httptest.NewRequest(http.MethodGet, "/api/v1/version", http.NoBody)); got.Code != 200 {
		t.Fatalf("nil APIMiddleware: status %d", got.Code)
	}
}

func TestQueryStringIsRefused(t *testing.T) {
	h := newTestHandler()
	for _, target := range []string{"/api/v1/version?x=1", "/api/v1/nope?x=1", "/api/v1/version?"} {
		assertError(t, serve(h, httptest.NewRequest(http.MethodGet, target, http.NoBody)), 400, httperr.CodeInvalid)
	}
	for target, want := range map[string]int{"/api/v1/version": 200, "/readyz?x=1": 200} {
		if rec := serve(h, httptest.NewRequest(http.MethodGet, target, http.NoBody)); rec.Code != want {
			t.Fatalf("%s = %d, want %d", target, rec.Code, want)
		}
	}
}

func TestDefaultBodyLimitIs16KiB(t *testing.T) {
	if DefaultBodyLimit != 16<<10 {
		t.Fatalf("DefaultBodyLimit = %d", DefaultBodyLimit)
	}
	var def, raised readOutcome
	h := newTestHandler(
		func(api chi.Router) { api.Post("/d", readBody(&def)) },
		func(api chi.Router) { api.With(BodyLimit(768<<10)).Post("/r", readBody(&raised)) },
	)
	serve(h, httptest.NewRequest(http.MethodPost, "/api/v1/d", bytes.NewReader(make([]byte, 16<<10+1))))
	var tooLarge *http.MaxBytesError
	if !errors.As(def.err, &tooLarge) {
		t.Fatalf("default route read error = %v, want *http.MaxBytesError", def.err)
	}
	serve(h, httptest.NewRequest(http.MethodPost, "/api/v1/r", bytes.NewReader(make([]byte, 100<<10))))
	if raised.err != nil || raised.read != 100<<10 {
		t.Fatalf("raised route: read %d, err %v", raised.read, raised.err)
	}
}

func TestMethodNotAllowedCarriesAllow(t *testing.T) {
	tests := []struct {
		method, target, remote, allow string
	}{
		{http.MethodPut, "/readyz", remoteAddr, "GET, HEAD"},
		{http.MethodDelete, "/api/v1/version", remoteAddr, "GET, HEAD"},
		{http.MethodOptions, "/readyz", remoteAddr, "GET, HEAD"},
		{http.MethodPost, "/healthz", loopbackAddr, "GET"},
	}
	h := newTestHandler()
	for _, tt := range tests {
		t.Run(tt.method+" "+tt.target, func(t *testing.T) {
			req := httptest.NewRequest(tt.method, tt.target, http.NoBody)
			req.RemoteAddr = tt.remote
			rec := serve(h, req)
			assertError(t, rec, http.StatusMethodNotAllowed, httperr.CodeMethodNotAllowed)
			if got := rec.Header().Get("Allow"); got != tt.allow {
				t.Fatalf("Allow = %q, want %q", got, tt.allow)
			}
		})
	}
}

func TestHeadReadyzAndVersion(t *testing.T) {
	srv := httptest.NewServer(newTestHandler())
	defer srv.Close()
	for _, p := range []string{"/readyz", "/api/v1/version"} {
		get, err := http.Get(srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		if err := get.Body.Close(); err != nil {
			t.Fatal(err)
		}
		head, err := http.Head(srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(head.Body)
		if err != nil {
			t.Fatal(err)
		}
		if err := head.Body.Close(); err != nil {
			t.Fatal(err)
		}
		if head.StatusCode != 200 || len(body) != 0 {
			t.Fatalf("HEAD %s = %d with %d body bytes", p, head.StatusCode, len(body))
		}
		for _, k := range []string{"Content-Type", "Cache-Control", "X-Content-Type-Options"} {
			if head.Header.Get(k) != get.Header.Get(k) {
				t.Fatalf("HEAD %s %s = %q, GET %q", p, k, head.Header.Get(k), get.Header.Get(k))
			}
		}
	}
}

func TestReadyzAnswersAHostlessHTTP10Get(t *testing.T) {
	srv := httptest.NewServer(newTestHandler())
	defer srv.Close()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := conn.Close(); err != nil {
			t.Log(err)
		}
	}()
	if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(conn, "GET /readyz HTTP/1.0\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(conn)
	if err != nil {
		t.Fatal(err)
	}
	out := string(raw)
	if !strings.HasPrefix(out, "HTTP/1.") || !strings.Contains(out, " 200 ") ||
		!strings.Contains(out, `{"version":"0.1.0","digest":"`+testDigest+`"}`) {
		t.Fatalf("response = %q", out)
	}
}

func TestStatusWriterDelegates(t *testing.T) {
	rec := httptest.NewRecorder()
	sw := &statusWriter{ResponseWriter: rec, conn: rec}
	if sw.Unwrap() != http.ResponseWriter(rec) {
		t.Fatal("Unwrap does not return the wrapped writer")
	}
	if err := sw.FlushError(); err != nil || !rec.Flushed || !sw.wrote {
		t.Fatalf("FlushError = %v, flushed %v, wrote %v", err, rec.Flushed, sw.wrote)
	}
	rec2 := httptest.NewRecorder()
	var w http.ResponseWriter = &statusWriter{ResponseWriter: rec2, conn: rec2}
	f, ok := w.(http.Flusher)
	if !ok {
		t.Fatal("the recovery writer is not an http.Flusher")
	}
	f.Flush()
	if !rec2.Flushed {
		t.Fatal("Flush did not reach the underlying writer")
	}
}

func TestHandlersCanFlushThroughTheStack(t *testing.T) {
	srv := httptest.NewServer(newTestHandler(func(api chi.Router) {
		api.Get("/stream", func(w http.ResponseWriter, _ *http.Request) {
			f, ok := w.(http.Flusher)
			if !ok {
				t.Error("no http.Flusher in the stack")
				return
			}
			if _, err := io.WriteString(w, "a"); err != nil {
				t.Error(err)
			}
			f.Flush()
		})
	}))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/api/v1/stream")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			t.Error(err)
		}
	}()
	if resp.StatusCode != 200 {
		t.Fatalf("status = %d, want 200 (a missing Flusher panics into a 500)", resp.StatusCode)
	}
}
