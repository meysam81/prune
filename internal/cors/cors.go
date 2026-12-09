// Package cors is the origin-pinned CORS middleware of the /api/v1 subtree
// (spec 6.4). It is handed to server.Deps.APIMiddleware, so it wraps every
// response of the subtree and answers preflights, which the router would
// refuse (an unrouted OPTIONS is 404, a routed one 405).
package cors

import "net/http"

const (
	allowMethods  = "GET, PUT, DELETE"
	allowHeaders  = "Authorization, Content-Type, If-None-Match"
	exposeHeaders = "ETag, Retry-After, Date"
	maxAge        = "600"
)

// Middleware allows origin, and only that exact Origin, to call the API from
// a browser. An empty origin returns a middleware that does nothing: no CORS
// headers, no Vary. Allow-Credentials is never sent.
func Middleware(origin string) func(http.Handler) http.Handler {
	if origin == "" {
		return func(next http.Handler) http.Handler { return next }
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Add("Vary", "Origin")
			match := r.Header.Get("Origin") == origin
			if match {
				h.Set("Access-Control-Allow-Origin", origin)
				h.Set("Access-Control-Expose-Headers", exposeHeaders)
			}
			if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
				h.Add("Vary", "Access-Control-Request-Method, Access-Control-Request-Headers")
				if match {
					h.Set("Access-Control-Allow-Methods", allowMethods)
					h.Set("Access-Control-Allow-Headers", allowHeaders)
					h.Set("Access-Control-Max-Age", maxAge)
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
