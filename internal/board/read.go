package board

import (
	"errors"
	"net/http"

	"github.com/meysam81/prune/internal/httperr"
)

// get answers GET /board: the stored envelope, or 304 when If-None-Match is
// exactly its validator.
func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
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
		h.unavailable(w, "read", err, 5)
		return
	}
	w.Header().Set("ETag", etag(rec.Ver, rec.Nonce))
	httperr.WriteJSON(w, http.StatusOK, envelope(rec))
}

// delete answers DELETE /board.
func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	a, _, _, ok := h.authenticate(w, r, http.MethodDelete)
	if !ok {
		return
	}
	if _, ok := h.readBody(w, r, a, MaxOtherBody); !ok {
		return
	}
	removed, err := h.d.Store.Delete(r.Context(), a.ID)
	if err != nil {
		h.unavailable(w, "delete", err, 5)
		return
	}
	if !removed {
		httperr.NotFound(w)
		return
	}
	noStore(w)
	w.WriteHeader(http.StatusNoContent)
}
