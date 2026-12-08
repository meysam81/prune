// Package web serves the built site. The files come from an fs.FS: the web
// build tag embeds them (embed.go); without it the binary has no site
// (none.go).
package web

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/meysam81/prune/internal/httperr"
)

const (
	cacheImmutable  = "public, max-age=31536000, immutable"
	cacheRevalidate = "no-cache"
	csp             = "frame-ancestors 'none'"
)

// newHandler serves site: pages and files by path, `x/` as `x/index.html`,
// a 301 from a directory without its slash, 404.html for a missing page and
// the JSON 404 for a missing file or anything under /api. No listings.
func newHandler(site fs.FS) http.Handler {
	etags := map[string]string{}
	if err := fs.WalkDir(site, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, rerr := fs.ReadFile(site, p)
		if rerr != nil {
			return rerr
		}
		sum := sha256.Sum256(b)
		etags[p] = `"` + hex.EncodeToString(sum[:16]) + `"`
		return nil
	}); err != nil {
		// An unreadable site serves nothing: every path is a 404.
		etags = map[string]string{}
	}
	return &handler{site: site, etags: etags}
}

type handler struct {
	site  fs.FS
	etags map[string]string
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		httperr.MethodNotAllowed(w)
		return
	}
	clean := path.Clean("/" + r.URL.Path)
	if clean == "/api" || strings.HasPrefix(clean, "/api/") {
		httperr.NotFound(w)
		return
	}
	name := strings.TrimPrefix(clean, "/")
	if name == "" {
		name = "."
	}
	slash := strings.HasSuffix(r.URL.Path, "/")

	info, err := fs.Stat(h.site, name)
	switch {
	case err != nil:
		h.missing(w, r, clean)
	case info.IsDir():
		index := path.Join(name, "index.html")
		if _, ok := h.etags[index]; !ok {
			h.missing(w, r, clean)
			return
		}
		if !slash && clean != "/" {
			target := clean + "/"
			if r.URL.RawQuery != "" {
				target += "?" + r.URL.RawQuery
			}
			// target starts with the single slash of a path.Clean result: never another host.
			http.Redirect(w, r, target, http.StatusMovedPermanently) //nolint:gosec // see above
			return
		}
		h.serveFile(w, r, index)
	case slash:
		h.missing(w, r, clean)
	default:
		h.serveFile(w, r, name)
	}
}

func (h *handler) serveFile(w http.ResponseWriter, r *http.Request, name string) {
	b, err := fs.ReadFile(h.site, name)
	if err != nil {
		httperr.NotFound(w)
		return
	}
	hd := w.Header()
	hd.Set("Content-Security-Policy", csp)
	if strings.HasPrefix(name, "_astro/") {
		hd.Set("Cache-Control", cacheImmutable)
	} else {
		hd.Set("Cache-Control", cacheRevalidate)
	}
	if etag, ok := h.etags[name]; ok {
		hd.Set("ETag", etag)
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(b))
}

// missing answers 404: 404.html for a page, the JSON error for a path with a
// file extension (a missing script or image is not a page).
func (h *handler) missing(w http.ResponseWriter, r *http.Request, clean string) {
	page, err := fs.ReadFile(h.site, "404.html")
	if path.Ext(clean) != "" || err != nil {
		httperr.NotFound(w)
		return
	}
	hd := w.Header()
	hd.Set("Content-Type", "text/html; charset=utf-8")
	hd.Set("Content-Security-Policy", csp)
	hd.Set("Cache-Control", cacheRevalidate)
	w.WriteHeader(http.StatusNotFound)
	if r.Method != http.MethodHead {
		if _, err := w.Write(page); err != nil {
			panic(http.ErrAbortHandler)
		}
	}
}
