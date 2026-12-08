//go:build !web

package web

import "net/http"

// Handler is nil without the web build tag: the binary serves the API only
// and `/` is the JSON 404.
func Handler() http.Handler { return nil }
