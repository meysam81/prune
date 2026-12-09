package cors

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const origin = "https://prune.day"

func run(t *testing.T, mw func(http.Handler) http.Handler, method string, hdr map[string]string) (*httptest.ResponseRecorder, *int) {
	t.Helper()
	calls := new(int)
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		*calls++
		w.WriteHeader(http.StatusTeapot)
	})
	r := httptest.NewRequest(method, "/api/v1/board", nil)
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	mw(next).ServeHTTP(rec, r)
	return rec, calls
}

func vary(rec *httptest.ResponseRecorder) string {
	return strings.Join(rec.Header().Values("Vary"), "|")
}

func TestPreflight(t *testing.T) {
	rec, calls := run(t, Middleware(origin), http.MethodOptions, map[string]string{
		"Origin":                         origin,
		"Access-Control-Request-Method":  "PUT",
		"Access-Control-Request-Headers": "authorization",
	})
	if rec.Code != 204 || *calls != 0 {
		t.Fatalf("status %d, next called %d times", rec.Code, *calls)
	}
	want := map[string]string{
		"Access-Control-Allow-Origin":   origin,
		"Access-Control-Allow-Methods":  "GET, PUT, DELETE",
		"Access-Control-Allow-Headers":  "Authorization, Content-Type, If-None-Match",
		"Access-Control-Max-Age":        "600",
		"Access-Control-Expose-Headers": "ETag, Retry-After, Date",
	}
	for k, v := range want {
		if got := rec.Header().Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if v := vary(rec); v != "Origin|Access-Control-Request-Method, Access-Control-Request-Headers" {
		t.Errorf("Vary = %q", v)
	}
}

func TestActualRequestHeaders(t *testing.T) {
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		rec, calls := run(t, Middleware(origin), method, map[string]string{"Origin": origin})
		if rec.Code != http.StatusTeapot || *calls != 1 {
			t.Fatalf("%s: status %d, calls %d", method, rec.Code, *calls)
		}
		if rec.Header().Get("Access-Control-Allow-Origin") != origin ||
			rec.Header().Get("Access-Control-Expose-Headers") != "ETag, Retry-After, Date" {
			t.Fatalf("%s: headers %v", method, rec.Header())
		}
		for _, h := range []string{"Access-Control-Allow-Methods", "Access-Control-Allow-Headers", "Access-Control-Max-Age"} {
			if rec.Header().Get(h) != "" {
				t.Errorf("%s: %s on an actual request", method, h)
			}
		}
		if vary(rec) != "Origin" {
			t.Errorf("Vary = %q", vary(rec))
		}
	}
}

func TestHeadersSetBeforeTheHandlerRuns(t *testing.T) {
	// Every status of the subtree carries them: set before next, so a handler
	// that answers 401, 404 or 500 cannot lose them.
	mw := Middleware(origin)
	var seen string
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		seen = w.Header().Get("Access-Control-Allow-Origin") + "|" + w.Header().Get("Vary")
		w.WriteHeader(500)
	})
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Origin", origin)
	mw(next).ServeHTTP(httptest.NewRecorder(), r)
	if seen != origin+"|Origin" {
		t.Fatalf("handler saw %q", seen)
	}
}

func TestOtherOriginGetsNothing(t *testing.T) {
	for _, o := range []string{"https://evil.example", "null", origin + "/", "https://prune.day:8443", "https://PRUNE.day", "http://prune.day", "", "https://prune.day.evil.example"} {
		for _, pre := range []bool{false, true} {
			hdr := map[string]string{}
			if o != "" {
				hdr["Origin"] = o
			}
			method := http.MethodGet
			if pre {
				method = http.MethodOptions
				hdr["Access-Control-Request-Method"] = "PUT"
			}
			rec, _ := run(t, Middleware(origin), method, hdr)
			for k := range rec.Header() {
				if strings.HasPrefix(k, "Access-Control-") {
					t.Errorf("origin %q preflight=%v: got %s", o, pre, k)
				}
			}
			if pre && rec.Code != 204 {
				t.Errorf("origin %q: preflight status %d", o, rec.Code)
			}
			if !strings.Contains(vary(rec), "Origin") {
				t.Errorf("origin %q: Vary = %q", o, vary(rec))
			}
		}
	}
}

func TestNeverCredentials(t *testing.T) {
	for _, pre := range []bool{false, true} {
		hdr := map[string]string{"Origin": origin}
		method := http.MethodGet
		if pre {
			method = http.MethodOptions
			hdr["Access-Control-Request-Method"] = "GET"
		}
		rec, _ := run(t, Middleware(origin), method, hdr)
		if _, ok := rec.Header()["Access-Control-Allow-Credentials"]; ok {
			t.Fatal("Allow-Credentials set")
		}
	}
}

func TestVaryOnEveryResponse(t *testing.T) {
	rec, _ := run(t, Middleware(origin), "GET", nil)
	if vary(rec) != "Origin" {
		t.Fatalf("Vary without an Origin header = %q", vary(rec))
	}
	// Appended, not replacing: a handler's own Vary survives.
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Header().Add("Vary", "Accept") })
	r := httptest.NewRequest("GET", "/", nil)
	w := httptest.NewRecorder()
	Middleware(origin)(next).ServeHTTP(w, r)
	if vary(w) != "Origin|Accept" {
		t.Fatalf("Vary = %q", vary(w))
	}
}

func TestOptionsWithoutRequestMethodIsNotAPreflight(t *testing.T) {
	rec, calls := run(t, Middleware(origin), http.MethodOptions, map[string]string{"Origin": origin})
	if *calls != 1 || rec.Code != http.StatusTeapot {
		t.Fatalf("status %d, calls %d", rec.Code, *calls)
	}
}

func TestEmptyOriginIsNoop(t *testing.T) {
	for _, hdr := range []map[string]string{nil, {"Origin": origin}, {"Origin": origin, "Access-Control-Request-Method": "PUT"}} {
		method := http.MethodGet
		if hdr["Access-Control-Request-Method"] != "" {
			method = http.MethodOptions
		}
		rec, calls := run(t, Middleware(""), method, hdr)
		if *calls != 1 || rec.Code != http.StatusTeapot {
			t.Fatalf("status %d, calls %d", rec.Code, *calls)
		}
		for k := range rec.Header() {
			if strings.HasPrefix(k, "Access-Control-") || k == "Vary" {
				t.Errorf("header %s set with no origin configured", k)
			}
		}
	}
}
