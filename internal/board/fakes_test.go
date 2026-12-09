package board_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/goccy/go-json"
	"github.com/meysam81/x/altcha"
	"github.com/rs/zerolog"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/httperr"
)

// clock is a fake wall clock for the handler.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func newClock() *clock { return &clock{t: time.Unix(vectorT, 0)} }

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

type row struct {
	pub   []byte
	rec   board.Record
	seen  int64
	birth int64
}

// fakeStore is an in-memory board.Store that records every call.
type fakeStore struct {
	mu    sync.Mutex
	rows  map[board.ID]*row
	calls []string
	// fail makes the named method return the error (Header, Read, Create,
	// Update, Touch, Delete, Count).
	fail map[string]error
	// updateResult, when set, overrides Update's answer (false, nil).
	updateLost bool
	// readHook runs inside Read before it answers (may block).
	readHook func()
	// readNotFound makes Read answer ErrNotFound.
	readNotFound bool
	// onUpdate counts Update calls.
	updates int
}

func newFakeStore() *fakeStore {
	return &fakeStore{rows: map[board.ID]*row{}, fail: map[string]error{}}
}

func (s *fakeStore) log(name string) error {
	s.calls = append(s.calls, name)
	return s.fail[name]
}

func (s *fakeStore) Calls() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.calls...)
}

func (s *fakeStore) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = nil
}

func (s *fakeStore) Seed(id board.ID, pub []byte, r board.Record, seen int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rows[id] = &row{pub: pub, rec: r, seen: seen, birth: seen}
}

func (s *fakeStore) Row(id board.ID) (board.Record, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.rows[id]
	if !ok {
		return board.Record{}, false
	}
	return r.rec, true
}

func (s *fakeStore) Seen(id board.ID) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rows[id].seen
}

func (s *fakeStore) Header(_ context.Context, id board.ID) (board.Header, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.log("Header"); err != nil {
		return board.Header{}, err
	}
	r, ok := s.rows[id]
	if !ok {
		return board.Header{}, board.ErrNotFound
	}
	return board.Header{PublicKey: bytes.Clone(r.pub), Ver: r.rec.Ver, Nonce: bytes.Clone(r.rec.Nonce), LastSeenDay: r.seen}, nil
}

func (s *fakeStore) Read(_ context.Context, id board.ID) (board.Record, error) {
	s.mu.Lock()
	hook := s.readHook
	s.mu.Unlock()
	if hook != nil {
		hook()
	}
	s.mu.Lock()
	err := s.log("Read")
	nf := s.readNotFound
	r, ok := s.rows[id]
	var rec board.Record
	if ok {
		rec = board.Record{Ver: r.rec.Ver, Nonce: bytes.Clone(r.rec.Nonce), Ct: bytes.Clone(r.rec.Ct)}
	}
	s.mu.Unlock()
	if err != nil {
		return board.Record{}, err
	}
	if nf || !ok {
		return board.Record{}, board.ErrNotFound
	}
	return rec, nil
}

func (s *fakeStore) Create(_ context.Context, n board.NewRecord, maxBoards int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.log("Create"); err != nil {
		return err
	}
	if _, ok := s.rows[n.ID]; ok {
		return board.ErrExists
	}
	if len(s.rows) >= maxBoards {
		return board.ErrFull
	}
	s.rows[n.ID] = &row{pub: bytes.Clone(n.PublicKey), rec: n.Record, seen: n.Day, birth: n.Day}
	return nil
}

func (s *fakeStore) Update(_ context.Context, id board.ID, baseVer int64, r board.Record, day int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.updates++
	if err := s.log("Update"); err != nil {
		return false, err
	}
	row, ok := s.rows[id]
	if s.updateLost || !ok || row.rec.Ver != baseVer || r.Ver <= baseVer {
		return false, nil
	}
	row.rec = r
	row.seen = max(row.seen, day)
	return true, nil
}

func (s *fakeStore) Touch(_ context.Context, id board.ID, day int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.log("Touch"); err != nil {
		return err
	}
	if r, ok := s.rows[id]; ok && day > r.seen {
		r.seen = day
	}
	return nil
}

func (s *fakeStore) Delete(_ context.Context, id board.ID) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.log("Delete"); err != nil {
		return false, err
	}
	_, ok := s.rows[id]
	delete(s.rows, id)
	return ok, nil
}

func (s *fakeStore) Count(context.Context) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.log("Count"); err != nil {
		return 0, err
	}
	return len(s.rows), nil
}

// deadlineRecorder is a recorder whose connection accepts read deadlines.
type deadlineRecorder struct{ *httptest.ResponseRecorder }

func (deadlineRecorder) SetReadDeadline(time.Time) error  { return nil }
func (deadlineRecorder) SetWriteDeadline(time.Time) error { return nil }

// failWriter fails every body write, as a client that disconnected.
type failWriter struct {
	h    http.Header
	code int
}

func (w *failWriter) Header() http.Header              { return w.h }
func (w *failWriter) WriteHeader(code int)             { w.code = code }
func (w *failWriter) Write([]byte) (int, error)        { return 0, io.ErrClosedPipe }
func (w *failWriter) SetReadDeadline(time.Time) error  { return nil }
func (w *failWriter) SetWriteDeadline(time.Time) error { return nil }

// direct is a handler wired on a bare chi router (paths without /api/v1),
// called without a server: tests recover a failed-write panic themselves.
type direct struct {
	t   *testing.T
	h   *board.Handler
	rt  chi.Router
	clk *clock
	st  *fakeStore
	log *bytes.Buffer
}

type directOpt func(*board.Deps)

func newDirect(t *testing.T, opts ...directOpt) *direct {
	t.Helper()
	d := &direct{t: t, clk: newClock(), st: newFakeStore(), log: &bytes.Buffer{}}
	zl := zerolog.New(d.log)
	lg := zl
	deps := board.Deps{Store: d.st, Altcha: nil, Log: &lg, Now: d.clk.Now, MaxBoards: 100}
	for _, o := range opts {
		o(&deps)
	}
	d.h = board.New(deps)
	d.rt = chi.NewRouter()
	d.h.Routes()(d.rt)
	return d
}

// do sends a request and returns the recorded response. The peer is
// 192.0.2.7 unless the request already has one.
func (d *direct) do(method, path, auth string, body io.Reader, hdr map[string]string) *httptest.ResponseRecorder {
	d.t.Helper()
	r := httptest.NewRequest(method, path, body)
	r.RemoteAddr = "192.0.2.7:4242"
	if auth != "" {
		r.Header.Set("Authorization", auth)
	}
	for k, v := range hdr {
		if v == "" {
			r.Header.Del(k)
			continue
		}
		r.Header.Set(k, v)
	}
	rec := deadlineRecorder{httptest.NewRecorder()}
	d.rt.ServeHTTP(rec, r)
	return rec.ResponseRecorder
}

func (d *direct) sign(method string, body []byte, withKey bool) string {
	return boardtest.AuthHeader(kit(), method, d.clk.Now().Unix(), body, withKey)
}

func (d *direct) seed(ver int64, nonceFill byte) {
	k := kit()
	d.st.Seed(k.ID, k.Pub, board.Record{Ver: ver, Nonce: bytes.Repeat([]byte{nonceFill}, 12), Ct: bytes.Repeat([]byte{nonceFill}, 32)}, 20000)
}

// errBody decodes an error response.
func errBody(t *testing.T, rec *httptest.ResponseRecorder) httperr.Body {
	t.Helper()
	var b httperr.Body
	if err := json.Unmarshal(rec.Body.Bytes(), &b); err != nil {
		t.Fatalf("body %q: %v", rec.Body, err)
	}
	return b
}

func wantErr(t *testing.T, rec *httptest.ResponseRecorder, status int, code httperr.Code) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d (%s), want %d %s", rec.Code, rec.Body, status, code)
	}
	if b := errBody(t, rec); b.Code != code {
		t.Fatalf("code = %q, want %q", b.Code, code)
	}
}

func contains(s string, subs ...string) string {
	for _, sub := range subs {
		if strings.Contains(s, sub) {
			return sub
		}
	}
	return ""
}

func chiRouter(h *board.Handler) chi.Router {
	rt := chi.NewRouter()
	h.Routes()(rt)
	return rt
}

// Note records a call made outside the store (the proof-of-work service).
func (s *fakeStore) Note(name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = append(s.calls, name)
}

// recAltcha records Verify into the store's call log and counts calls.
type recAltcha struct {
	inner board.Altcha
	st    *fakeStore
	n     atomic.Int64
}

func (a *recAltcha) NewChallenge() (altcha.Challenge, error) { return a.inner.NewChallenge() }

func (a *recAltcha) Verify(ctx context.Context, payload string) error {
	a.n.Add(1)
	a.st.Note("Altcha.Verify")
	return a.inner.Verify(ctx, payload)
}

func withAltcha(a board.Altcha) directOpt { return func(d *board.Deps) { d.Altcha = a } }

func withStore(s board.Store) directOpt { return func(d *board.Deps) { d.Store = s } }

func withMax(n int) directOpt { return func(d *board.Deps) { d.MaxBoards = n } }

func withProxies(t *testing.T, cidrs ...string) directOpt {
	return func(d *board.Deps) { d.Proxies = prefixes(t, cidrs...) }
}

var ip = netip.MustParseAddr

func netipAddr(s string) netip.Addr { return netip.MustParseAddr(s) }
