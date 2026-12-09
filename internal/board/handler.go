// Package board is the signed board API: the Prune-Sig verifier, the
// handlers of GET /altcha/challenge and PUT, GET and DELETE /board, and every
// limit of spec 7.2. It declares the Store it needs; internal/storage
// satisfies it.
package board

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/meysam81/x/altcha"

	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/limit"
	"github.com/meysam81/prune/internal/logger"
	"github.com/meysam81/prune/internal/server"
)

// Altcha is the proof-of-work service: x/altcha's *Service satisfies it.
type Altcha interface {
	NewChallenge() (altcha.Challenge, error)
	Verify(ctx context.Context, payload string) error
}

// Deps is what the handlers run on.
type Deps struct {
	Store     Store
	Altcha    Altcha
	Log       *logger.Logger
	Now       func() time.Time
	MaxBoards int
	// Proxies are the trusted proxy ranges (PRUNE_TRUSTED_PROXIES).
	Proxies []netip.Prefix
	// BodyReadTimeout is the deadline for reading a body; zero means
	// BodyReadTimeout.
	BodyReadTimeout time.Duration
}

// Envelope is a board as it travels: base64url without padding.
type Envelope struct {
	V   int    `json:"v"`
	Ver int64  `json:"ver"`
	N   string `json:"n"`
	Ct  string `json:"ct"`
}

// Handler serves the board API.
type Handler struct {
	d       Deps
	log     *logger.Logger
	ips     *IPResolver
	timeout time.Duration

	challenges *limit.Window[netip.Addr]
	creates    *limit.Window[netip.Addr]
	committed  *limit.Window[ID]
	gate       *limit.Gate[netip.Addr]

	// parse decodes a PUT body; a field so a test can make it panic.
	parse func([]byte) (PutRequest, Record, error)
}

// New builds a Handler.
func New(d Deps) *Handler {
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Log == nil {
		d.Log = logger.NopPtr()
	}
	timeout := d.BodyReadTimeout
	if timeout <= 0 {
		timeout = BodyReadTimeout
	}
	return &Handler{
		d:          d,
		log:        d.Log,
		ips:        &IPResolver{Trusted: d.Proxies},
		timeout:    timeout,
		challenges: limit.NewWindow[netip.Addr](ChallengesPerMinute, time.Minute, maxLimiterKeys, d.Now),
		creates:    limit.NewWindow[netip.Addr](CreatesPerIPPerHour, time.Hour, maxLimiterKeys, d.Now),
		committed:  limit.NewWindow[ID](CommittedPerHour, time.Hour, d.MaxBoards+committedSlack, d.Now),
		gate:       limit.NewGate[netip.Addr](TransfersInstance, TransfersPerIP),
		parse:      parsePut,
	}
}

// Routes registers the board routes on the /api/v1 sub-router. Route
// middleware goes through With: chi panics on Use once a route exists.
func (h *Handler) Routes() server.RouteFunc {
	return func(api chi.Router) {
		api.Get("/altcha/challenge", h.challenge)
		api.With(bodyLimit(MaxPutBody)).Put("/board", h.put)
		api.With(bodyLimit(MaxOtherBody)).Get("/board", h.get)
		api.With(bodyLimit(MaxOtherBody)).Delete("/board", h.delete)
	}
}

// bodyLimit is server.BodyLimit plus Connection: close while a body may be
// unread. Without it net/http drains up to 256 KiB of an unread body before
// it sends the response, so a refusal (401, 404, 413) would wait for a client
// that sends its body slowly or never. readBody lifts the header once the
// body is consumed.
func bodyLimit(n int64) func(http.Handler) http.Handler {
	limited := server.BodyLimit(n)
	return func(next http.Handler) http.Handler {
		inner := limited(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.ContentLength != 0 {
				w.Header().Set("Connection", "close")
			}
			inner.ServeHTTP(w, r)
		})
	}
}

// Sweep drops every expired limiter window.
func (h *Handler) Sweep() {
	h.challenges.Sweep()
	h.creates.Sweep()
	h.committed.Sweep()
}

// TrackedKeys is the number of limiter keys held in memory (a diagnostic, and
// how a test sees the sweeper work).
func (h *Handler) TrackedKeys() int {
	return h.challenges.Len() + h.creates.Len() + h.committed.Len()
}

// RunSweeper sweeps every interval until ctx ends.
func (h *Handler) RunSweeper(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.Sweep()
		}
	}
}

// dayOf is the UTC day number of t (unix seconds / 86400), as storage.Day.
func dayOf(t time.Time) int64 { return t.UTC().Unix() / 86400 }

// retrySeconds rounds d up to whole seconds, at least 1.
func retrySeconds(d time.Duration) int {
	return max(int((d+time.Second-1)/time.Second), 1)
}

func (h *Handler) clientIP(r *http.Request) netip.Addr {
	if h.ips.WarnIfUnset(r) {
		h.log.Warn().Msg("X-Forwarded-For seen but PRUNE_TRUSTED_PROXIES is empty: every user behind the proxy shares one limit")
	}
	return h.ips.Key(r)
}

// noStore marks a response uncacheable.
func noStore(w http.ResponseWriter) { w.Header().Set("Cache-Control", "no-store") }

// unavailable answers a store or internal fault: logged without identifiers,
// 503 with a Retry-After of retry seconds.
func (h *Handler) unavailable(w http.ResponseWriter, op string, err error, retry int) {
	h.log.Error().Str("op", op).Err(err).Msg("board request failed")
	msg := httperr.MsgBusy
	if retry >= 60 {
		msg = httperr.MsgUnavailable
	}
	httperr.WriteRetry(w, http.StatusServiceUnavailable, httperr.CodeUnavailable, msg, retry)
}

func invalid(w http.ResponseWriter) {
	httperr.Write(w, http.StatusBadRequest, httperr.CodeInvalid, httperr.MsgInvalid)
}

func unauthorized(w http.ResponseWriter) {
	httperr.Write(w, http.StatusUnauthorized, httperr.CodeUnauthorized, httperr.MsgUnauthorized)
}

func rateLimited(w http.ResponseWriter, retry time.Duration) {
	httperr.WriteRetry(w, http.StatusTooManyRequests, httperr.CodeRateLimited, httperr.MsgRateLimited, retrySeconds(retry))
}

func busy(w http.ResponseWriter) {
	httperr.WriteRetry(w, http.StatusServiceUnavailable, httperr.CodeUnavailable, httperr.MsgBusy, 1)
}

// authenticate runs spec 6.1 steps 1 to 3 and the day touch. It answers every
// failure itself (ok false). For PUT, an unknown id is not a failure: found is
// false and the caller creates. No body is read here.
func (h *Handler) authenticate(w http.ResponseWriter, r *http.Request, method string) (a Auth, hdr Header, found, ok bool) {
	a, err := ParseAuth(r.Header)
	if err != nil {
		invalid(w)
		return a, hdr, false, false
	}
	now := h.d.Now()
	if !a.SkewOK(now) {
		httperr.Write(w, http.StatusUnauthorized, httperr.CodeClockSkew, httperr.MsgClockSkew)
		return a, hdr, false, false
	}
	hdr, err = h.d.Store.Header(r.Context(), a.ID)
	switch {
	case errors.Is(err, ErrNotFound):
		if method == http.MethodPut {
			return a, Header{}, false, true
		}
		httperr.NotFound(w)
		return a, hdr, false, false
	case err != nil:
		h.unavailable(w, "header", err, 5)
		return a, hdr, false, false
	}
	if !a.Verify(method, hdr.PublicKey) {
		unauthorized(w)
		return a, hdr, false, false
	}
	if day := dayOf(now); day > hdr.LastSeenDay {
		if err := h.d.Store.Touch(r.Context(), a.ID, day); err != nil {
			h.log.Warn().Err(err).Msg("touch failed")
		}
	}
	return a, hdr, true, true
}

// readBody reads the request body under the read deadline and the size cap
// and checks its SHA-256 against d. It answers every failure itself.
func (h *Handler) readBody(w http.ResponseWriter, r *http.Request, a Auth, maxBytes int64) ([]byte, bool) {
	rc := http.NewResponseController(w)
	if err := rc.SetReadDeadline(time.Now().Add(h.timeout)); err != nil {
		h.unavailable(w, "read deadline", err, 5)
		return nil, false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBytes))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			httperr.TooLarge(w)
		} else {
			invalid(w)
		}
		return nil, false
	}
	w.Header().Del("Connection")
	// The server's write clock started with the headers: give the answer its
	// whole window now that a slow upload is over.
	if err := rc.SetWriteDeadline(time.Now().Add(server.WriteTimeout)); err != nil {
		h.unavailable(w, "write deadline", err, 5)
		return nil, false
	}
	if sha256.Sum256(body) != a.D {
		invalid(w)
		return nil, false
	}
	return body, true
}

// etag is the validator of GET /board: "<ver>.<n>", n being the stored nonce
// as the envelope spells it (owner decision E1).
func etag(ver int64, nonce []byte) string {
	return `"` + strconv.FormatInt(ver, 10) + "." + base64.RawURLEncoding.EncodeToString(nonce) + `"`
}

func envelope(r Record) Envelope {
	e := base64.RawURLEncoding
	return Envelope{V: 1, Ver: r.Ver, N: e.EncodeToString(r.Nonce), Ct: e.EncodeToString(r.Ct)}
}
