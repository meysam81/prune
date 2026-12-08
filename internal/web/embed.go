//go:build web

package web

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed all:dist
var dist embed.FS

// Handler serves the built site embedded at build time.
func Handler() http.Handler {
	site, err := fs.Sub(dist, "dist")
	if err != nil {
		panic("web: embedded site: " + err.Error())
	}
	return newHandler(site)
}
