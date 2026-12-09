package board

import "net/netip"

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

// SetParser replaces the request-body parser (a seam to make it panic).
func SetParser(h *Handler, f func([]byte) (PutRequest, Record, error)) { h.parse = f }

// AcquireForTest takes a transfer slot for an address, as an upload would.
func AcquireForTest(h *Handler, a netip.Addr) (func(), bool) { return h.gate.Acquire(a) }

// AcquireUploadForTest takes an upload slot for an address.
func AcquireUploadForTest(h *Handler, a netip.Addr) (func(), bool) { return h.uploads.Acquire(a) }

// Held is the number of upload and transfer slots in use.
func Held(h *Handler) (uploads, transfers int) { return h.uploads.InUse(), h.gate.InUse() }
