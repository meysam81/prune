package board

import (
	"net/http"

	"github.com/meysam81/prune/internal/httperr"
)

// challenge answers GET /altcha/challenge: the library's challenge JSON,
// rate-limited per client IP.
func (h *Handler) challenge(w http.ResponseWriter, r *http.Request) {
	if retry, ok := h.challenges.Allow(h.clientIP(r), 1); !ok {
		rateLimited(w, retry)
		return
	}
	ch, err := h.d.Altcha.NewChallenge()
	if err != nil {
		h.unavailable(w, "challenge", err, 5)
		return
	}
	noStore(w)
	httperr.WriteJSON(w, http.StatusOK, ch)
}
