package board

import (
	"errors"
	"net/http"
	"time"

	"github.com/meysam81/prune/internal/httperr"
)

// get answers GET /board: the stored envelope, or 304 when If-None-Match is
// exactly its validator.
func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	if refuseBody(w, r) {
		return
	}
	a, hdr, _, ok := h.authenticate(w, r, http.MethodGet)
	if !ok {
		return
	}
	if _, ok := h.readBody(w, r, a, MaxOtherBody); !ok {
		return
	}
	noStore(w)
	// Exact string match on purpose: no weak comparison, no list, no "*" (spec 6, E1).
	if inm := r.Header.Values("If-None-Match"); len(inm) == 1 && inm[0] == etag(hdr.Ver, hdr.Nonce) {
		w.Header().Set("ETag", inm[0])
		w.WriteHeader(http.StatusNotModified)
		return
	}
	release, ok := h.gate.Acquire(h.clientIP(r))
	if !ok {
		busy(w)
		return
	}
	defer release()
	rec, err := h.d.Store.Read(r.Context(), a.ID)
	if errors.Is(err, ErrNotFound) {
		httperr.NotFound(w)
		return
	}
	if err != nil {
		h.fault(w, "read", err)
		return
	}
	w.Header().Set("ETag", etag(rec.Ver, rec.Nonce))
	httperr.WriteJSON(w, http.StatusOK, envelope(rec))
}

// delete answers DELETE /board.
func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	if refuseBody(w, r) {
		return
	}
	a, _, _, ok := h.authenticate(w, r, http.MethodDelete)
	if !ok {
		return
	}
	if _, ok := h.readBody(w, r, a, MaxOtherBody); !ok {
		return
	}
	removed, err := h.d.Store.Delete(r.Context(), a.ID)
	if err != nil {
		h.fault(w, "delete", err)
		return
	}
	if !removed {
		httperr.NotFound(w)
		return
	}
	noStore(w)
	w.WriteHeader(http.StatusNoContent)
}

// refuseBody answers 400 invalid, before the signature and without reading
// anything, when a GET or DELETE announces a body (a length other than 0,
// including unknown, or a transfer encoding). Neither carries one, and only
// PUT takes the uploads gate that bounds slow bodies. The server's security
// headers already ask for Connection: close on such a request, but after the
// answer net/http still drains the unread body (up to 256 KiB) and would wait
// on a stalled one until its own read timeout, holding the connection: an
// expired read deadline ends that at once.
func refuseBody(w http.ResponseWriter, r *http.Request) bool {
	if r.ContentLength == 0 && len(r.TransferEncoding) == 0 {
		return false
	}
	// A writer without read deadlines (a test recorder) has no connection to
	// release.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now()) //nolint:errcheck // no deadline support, no connection to release
	invalid(w)
	return true
}
