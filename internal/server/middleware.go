package server

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/netip"
	"path"
	"strings"

	"github.com/meysam81/prune/internal/httperr"
)

// DefaultBodyLimit caps every /api/v1 request body whose route sets no cap
// of its own with BodyLimit.
const DefaultBodyLimit = 16 << 10

// proxyPrefixes start the names (lower case) of headers a proxy adds. A proxy
// on the same host connects over loopback, so any of them shuts the probes.
var proxyPrefixes = []string{"x-forwarded-", "x-real-", "cf-", "true-client-", "x-client-"}

// proxied reports whether h shows the request came through a proxy: Via,
// Forwarded or a header with a proxy prefix, in any letter case.
func proxied(h http.Header) bool {
	for k := range h {
		k = strings.ToLower(k)
		if k == "via" || k == "forwarded" {
			return true
		}
		for _, p := range proxyPrefixes {
			if strings.HasPrefix(k, p) {
				return true
			}
		}
	}
	return false
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		h.Set("Strict-Transport-Security", "max-age=31536000")
		h.Set("Cache-Control", "no-store")
		// net/http drains up to 256 KiB of an unread request body before it
		// sends any response, so a body that stalls would hold back even a
		// 404. Closing the connection skips the drain; a handler that
		// consumes its body (the board routes) lifts the header again.
		if r.ContentLength != 0 {
			h.Set("Connection", "close")
		}
		next.ServeHTTP(w, r)
	})
}

// knownMethodsOnly answers 405 to any method outside the ones HTTP clients
// use, before the router: the router's metrics label requests by method, so
// arbitrary method tokens would add series without bound.
func knownMethodsOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut,
			http.MethodPatch, http.MethodDelete, http.MethodOptions:
			next.ServeHTTP(w, r)
		default:
			httperr.MethodNotAllowed(w)
		}
	})
}

// loopbackOnly answers /healthz and /metrics with the normal 404 unless the
// caller is a direct loopback connection.
func loopbackOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (isProbe(r.URL.Path) || isProbe(r.URL.RawPath)) && !directLoopback(r) {
			httperr.NotFound(w)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// isProbe reports whether p cleans to a probe path (chimux's defaults). The
// router routes on the cleaned escaped path when there is one, so the guard
// checks both forms: /a%2Fb/../metrics decodes to /a/b/../metrics but routes
// to /metrics.
func isProbe(p string) bool {
	switch path.Clean(p) {
	case "/healthz", "/metrics":
		return true
	default:
		return false
	}
}

// directLoopback reports whether r comes straight from a loopback peer, with
// no proxy header. An unparsable RemoteAddr is not loopback.
func directLoopback(r *http.Request) bool {
	if proxied(r.Header) {
		return false
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return false
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	return ip.IsLoopback() // netip treats an IPv4-mapped address as its IPv4 form
}

// originalBodyKey holds the request body as the server handed it over,
// before any cap wrapped it.
type originalBodyKey struct{}

// capBody returns a shallow copy of r whose body is the original body capped
// at n bytes. Wrapping the original, not the current body, lets a route's cap
// replace the default instead of nesting inside it.
func capBody(w http.ResponseWriter, r *http.Request, n int64) *http.Request {
	if r.Body == nil {
		return r
	}
	ctx := r.Context()
	body, ok := ctx.Value(originalBodyKey{}).(io.ReadCloser)
	if !ok {
		body = r.Body
		ctx = context.WithValue(ctx, originalBodyKey{}, body)
	}
	r = r.WithContext(ctx)
	r.Body = http.MaxBytesReader(w, body, n)
	return r
}

// defaultBodyLimit caps the body at DefaultBodyLimit as it is read and never
// refuses on Content-Length, so a route that raises its cap with BodyLimit is
// never cut off by the default. A handler whose read fails with
// *http.MaxBytesError answers httperr.TooLarge.
func defaultBodyLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, capBody(w, r, DefaultBodyLimit))
	})
}

// BodyLimit caps a route's body at n bytes in place of the default. It
// refuses a declared Content-Length over n with 413 before the handler runs;
// a chunked body over n fails the handler's read with *http.MaxBytesError.
// Apply it before anything reads the body.
func BodyLimit(n int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.ContentLength > n {
				httperr.TooLarge(w)
				return
			}
			next.ServeHTTP(w, capBody(w, r, n))
		})
	}
}

// refuseQuery answers 400 invalid to any query string: no /api/v1 route takes
// one.
func refuseQuery(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery != "" || strings.HasSuffix(r.RequestURI, "?") {
			httperr.Write(w, http.StatusBadRequest, httperr.CodeInvalid, httperr.MsgInvalid)
			return
		}
		next.ServeHTTP(w, r)
	})
}
