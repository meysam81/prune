package board

// Test seams for the external test package (boardtest imports board, so
// tests that sign requests cannot live in package board itself).

// ETag exposes etag.
var ETag = etag

// ChallengeKeys is the number of tracked challenge-limiter keys.
func ChallengeKeys(h *Handler) int { return h.challenges.Len() }

// CreateKeys is the number of tracked create-limiter keys.
func CreateKeys(h *Handler) int { return h.creates.Len() }

// CommittedKeys is the number of tracked committed-bytes keys.
func CommittedKeys(h *Handler) int { return h.committed.Len() }

// ChargeCommitted charges n bytes to a board's hourly budget.
func ChargeCommitted(h *Handler, id ID, n int64) { h.committed.Charge(id, n) }

// ParsePut exposes parsePut.
var ParsePut = parsePut

// ErrTooLarge exposes errTooLarge.
var ErrTooLarge = errTooLarge
