package web

import (
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func testSite() fstest.MapFS {
	return fstest.MapFS{
		"index.html":      {Data: []byte("<html>home</html>")},
		"404.html":        {Data: []byte("<html>gone</html>")},
		"app/index.html":  {Data: []byte("<html>app</html>")},
		"_astro/x.abc.js": {Data: []byte("console.log(1)")},
		"_astro/empty":    {Mode: fs.ModeDir},
		"robots.txt":      {Data: []byte("User-agent: *")},
		"favicon.svg":     {Data: []byte("<svg/>")},
		"api/anything":    {Data: []byte("secret")},
	}
}

func get(h http.Handler, method, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, target, http.NoBody))
	return rec
}

func TestRootAndPages(t *testing.T) {
	h := newHandler(testSite())
	rec := get(h, http.MethodGet, "/")
	if rec.Code != 200 || rec.Body.String() != "<html>home</html>" {
		t.Fatalf("/ = %d %q", rec.Code, rec.Body)
	}
	wantHeaders := map[string]string{
		"Content-Type":            "text/html; charset=utf-8",
		"Cache-Control":           "no-cache",
		"Content-Security-Policy": "frame-ancestors 'none'",
		"X-Content-Type-Options":  "nosniff",
	}
	for k, v := range wantHeaders {
		if got := rec.Header().Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	etag := rec.Header().Get("ETag")
	if etag == "" || strings.HasPrefix(etag, "W/") {
		t.Fatalf("ETag = %q, want a strong one", etag)
	}
	if rec := get(h, http.MethodGet, "/app/"); rec.Body.String() != "<html>app</html>" {
		t.Fatalf("/app/ = %q", rec.Body)
	}
	rec = get(h, http.MethodGet, "/app")
	if rec.Code != http.StatusMovedPermanently || rec.Header().Get("Location") != "/app/" {
		t.Fatalf("/app = %d %q", rec.Code, rec.Header().Get("Location"))
	}
	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	req.Header.Set("If-None-Match", etag)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("If-None-Match = %d", rec.Code)
	}
	rec = get(h, http.MethodHead, "/")
	if rec.Code != 200 || rec.Body.Len() != 0 {
		t.Fatalf("HEAD / = %d with %d bytes", rec.Code, rec.Body.Len())
	}
}

func TestHashedAssetsAreImmutable(t *testing.T) {
	rec := get(newHandler(testSite()), http.MethodGet, "/_astro/x.abc.js")
	if got := rec.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Fatalf("Content-Type = %q", ct)
	}
}

func TestNoListingsAndMissingPaths(t *testing.T) {
	h := newHandler(testSite())
	for _, p := range []string{"/_astro/", "/_astro", "/_astro/empty/"} {
		if rec := get(h, http.MethodGet, p); rec.Code != 404 || strings.Contains(rec.Body.String(), "x.abc.js") {
			t.Fatalf("%s = %d %q", p, rec.Code, rec.Body)
		}
	}
	rec := get(h, http.MethodGet, "/missing/")
	if rec.Code != 404 || rec.Body.String() != "<html>gone</html>" || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("/missing/ = %d %q %q", rec.Code, rec.Body, rec.Header().Get("Content-Type"))
	}
	for _, p := range []string{"/missing.js", "/api/anything", "/api", "/api/"} {
		rec := get(h, http.MethodGet, p)
		if rec.Code != 404 || rec.Header().Get("Content-Type") != "application/json" ||
			!strings.Contains(rec.Body.String(), `"code":"not_found"`) {
			t.Fatalf("%s = %d %q %q", p, rec.Code, rec.Header().Get("Content-Type"), rec.Body)
		}
	}
}

func TestHostileTargetsStayInside(t *testing.T) {
	h := newHandler(testSite())
	for _, p := range []string{"//evil.com/app", "/app/../../etc/passwd", "/%2e%2e/index.html", "/app%2f..%2f..%2fx", "//app", "///"} {
		rec := get(h, http.MethodGet, p)
		if loc := rec.Header().Get("Location"); loc != "" && (!strings.HasPrefix(loc, "/") || strings.HasPrefix(loc, "//")) {
			t.Fatalf("%s redirects to %q", p, loc)
		}
		body, err := io.ReadAll(rec.Body)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(body), "root:") {
			t.Fatalf("%s leaked a file outside the site", p)
		}
		if rec.Code != 200 && rec.Code != 404 && rec.Code != 301 {
			t.Fatalf("%s = %d", p, rec.Code)
		}
	}
}

func TestOtherMethodsAreRefused(t *testing.T) {
	rec := get(newHandler(testSite()), http.MethodPost, "/")
	if rec.Code != http.StatusMethodNotAllowed || rec.Header().Get("Allow") != "GET, HEAD" {
		t.Fatalf("POST / = %d %q", rec.Code, rec.Header().Get("Allow"))
	}
}
