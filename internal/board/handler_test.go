package board_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/goccy/go-json"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
	"github.com/meysam81/prune/internal/server"
	"github.com/meysam81/prune/internal/storage"
	"github.com/meysam81/x/altcha"
)

func newAltcha(t testing.TB) *altcha.Service {
	t.Helper()
	key, err := altcha.RandomKey()
	if err != nil {
		t.Fatal(err)
	}
	svc, err := altcha.New(altcha.Config{HMACKey: key, Cost: 1}, altcha.NewMemoryStore())
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func TestChallengeIssuedAndNoStore(t *testing.T) {
	d := newDirect(t, func(dp *board.Deps) { dp.Altcha = newAltcha(t) })
	rec := d.do("GET", "/altcha/challenge", "", nil, nil)
	if rec.Code != 200 {
		t.Fatalf("status = %d %s", rec.Code, rec.Body)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("cache-control = %q", cc)
	}
	var ch struct {
		Parameters struct {
			Algorithm string `json:"algorithm"`
		} `json:"parameters"`
		Signature string `json:"signature"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &ch); err != nil {
		t.Fatal(err)
	}
	if ch.Parameters.Algorithm == "" || ch.Signature == "" {
		t.Fatalf("challenge = %s", rec.Body)
	}
	if calls := d.st.Calls(); len(calls) != 0 {
		t.Fatalf("store called: %v", calls)
	}
}

type failingAltcha struct{ err error }

func (f failingAltcha) NewChallenge() (altcha.Challenge, error) { return altcha.Challenge{}, f.err }
func (f failingAltcha) Verify(context.Context, string) error    { return f.err }

func TestChallengeFaultIs503(t *testing.T) {
	d := newDirect(t, func(dp *board.Deps) { dp.Altcha = failingAltcha{errors.New("boom")} })
	rec := d.do("GET", "/altcha/challenge", "", nil, nil)
	wantErr(t, rec, 503, httperr.CodeUnavailable)
	if rec.Header().Get("Retry-After") != "5" {
		t.Fatalf("retry-after = %q", rec.Header().Get("Retry-After"))
	}
	if strings.Contains(rec.Body.String(), "boom") {
		t.Fatal("error text leaked")
	}
}

func TestChallengePerIPLimit(t *testing.T) {
	trusted := newDirect(t, func(dp *board.Deps) {
		dp.Altcha = newAltcha(t)
		dp.Proxies = prefixes(t, "192.0.2.0/24")
	})
	xff := func(v string) map[string]string { return map[string]string{"X-Forwarded-For": v} }
	for i := range 30 {
		if rec := trusted.do("GET", "/altcha/challenge", "", nil, xff("198.51.100.1")); rec.Code != 200 {
			t.Fatalf("request %d = %d", i+1, rec.Code)
		}
	}
	rec := trusted.do("GET", "/altcha/challenge", "", nil, xff("198.51.100.1"))
	wantErr(t, rec, 429, httperr.CodeRateLimited)
	if ra := rec.Header().Get("Retry-After"); ra != "60" {
		t.Fatalf("retry-after = %q", ra)
	}
	trusted.clk.Advance(30 * time.Second)
	if ra := trusted.do("GET", "/altcha/challenge", "", nil, xff("198.51.100.1")).Header().Get("Retry-After"); ra != "30" {
		t.Fatalf("retry-after after 30 s = %q", ra)
	}
	if rec := trusted.do("GET", "/altcha/challenge", "", nil, xff("198.51.100.2")); rec.Code != 200 {
		t.Fatalf("another IP = %d", rec.Code)
	}
	trusted.clk.Advance(31 * time.Second)
	if rec := trusted.do("GET", "/altcha/challenge", "", nil, xff("198.51.100.1")); rec.Code != 200 {
		t.Fatalf("after the window = %d", rec.Code)
	}

	// An untrusted peer rotating X-Forwarded-For stays in one bucket.
	open := newDirect(t, func(dp *board.Deps) { dp.Altcha = newAltcha(t) })
	for i := range 30 {
		open.do("GET", "/altcha/challenge", "", nil, xff(fmt.Sprintf("198.51.100.%d", i)))
	}
	wantErr(t, open.do("GET", "/altcha/challenge", "", nil, xff("203.0.113.99")), 429, httperr.CodeRateLimited)
}

func TestAuthOrder(t *testing.T) {
	k := kit()
	for _, method := range []string{"GET", "DELETE"} {
		t.Run(method, func(t *testing.T) {
			rows := []struct {
				name    string
				auth    func(d *direct) string
				seed    bool
				status  int
				code    httperr.Code
				calls   []string
				present bool // row must survive
			}{
				{"malformed", func(*direct) string { return "garbage" }, true, 400, httperr.CodeInvalid, nil, true},
				{"no header", func(*direct) string { return "" }, true, 400, httperr.CodeInvalid, nil, true},
				{"skew", func(d *direct) string {
					return boardtest.AuthHeader(k, method, d.clk.Now().Unix()-121, nil, false)
				}, true, 401, httperr.CodeClockSkew, nil, true},
				{"unknown id", func(d *direct) string { return d.sign(method, nil, false) }, false, 404, httperr.CodeNotFound, []string{"Header"}, false},
				{"wrong key", func(d *direct) string {
					o := boardtest.DeriveKeys(bytes.Repeat([]byte{7}, 16))
					o.ID = k.ID // right id, key that is not the stored one
					return boardtest.AuthHeader(o, method, d.clk.Now().Unix(), nil, false)
				}, true, 401, httperr.CodeUnauthorized, []string{"Header"}, true},
				{"signed for the other method", func(d *direct) string {
					other := "PUT"
					return boardtest.AuthHeader(k, other, d.clk.Now().Unix(), nil, false)
				}, true, 401, httperr.CodeUnauthorized, []string{"Header"}, true},
			}
			for _, tc := range rows {
				t.Run(tc.name, func(t *testing.T) {
					d := newDirect(t)
					if tc.seed {
						d.seed(1, 1)
					}
					d.st.Reset()
					rec := d.do(method, "/board", tc.auth(d), nil, nil)
					wantErr(t, rec, tc.status, tc.code)
					got := d.st.Calls()
					if fmt.Sprint(got) != fmt.Sprint(tc.calls) {
						t.Fatalf("store calls = %v, want %v", got, tc.calls)
					}
					if _, ok := d.st.Row(k.ID); ok != tc.present {
						t.Fatalf("row present = %v", ok)
					}
				})
			}
		})
	}
}

func TestStoreFailure503(t *testing.T) {
	for _, name := range []string{"Header", "Read", "Delete"} {
		t.Run(name, func(t *testing.T) {
			d := newDirect(t)
			d.seed(1, 1)
			d.st.fail[name] = errors.New("disk on fire")
			method := "GET"
			if name == "Delete" {
				method = "DELETE"
			}
			rec := d.do(method, "/board", d.sign(method, nil, false), nil, nil)
			wantErr(t, rec, 503, httperr.CodeUnavailable)
			if rec.Header().Get("Retry-After") != "5" {
				t.Fatalf("retry-after = %q", rec.Header().Get("Retry-After"))
			}
			if strings.Contains(rec.Body.String(), "disk on fire") {
				t.Fatal("error text sent to the client")
			}
			if !strings.Contains(d.log.String(), "disk on fire") {
				t.Fatalf("not logged: %q", d.log)
			}
			auth := d.sign(method, nil, false)
			if w := contains(d.log.String(), kit().ID.String(), auth, "192.0.2."); w != "" {
				t.Fatalf("log carries %q: %s", w, d.log)
			}
		})
	}
}

func TestTouchOncePerDayAndFailureIsLogged(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1) // last seen day 20000, far before the fake clock
	if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	today := d.clk.Now().Unix() / 86400
	if d.st.Seen(kit().ID) != today {
		t.Fatalf("seen = %d, want %d", d.st.Seen(kit().ID), today)
	}
	d.st.Reset()
	if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	for _, c := range d.st.Calls() {
		if c == "Touch" {
			t.Fatal("touched twice in one day")
		}
	}
	// A failing touch never fails the request.
	d2 := newDirect(t)
	d2.seed(1, 1)
	d2.st.fail["Touch"] = errors.New("locked")
	if rec := d2.do("GET", "/board", d2.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatalf("status = %d", rec.Code)
	}
	if !strings.Contains(d2.log.String(), "touch failed") {
		t.Fatalf("log = %q", d2.log)
	}
}

// panicBody fails the test if anything reads it.
type panicBody struct{ t *testing.T }

func (p panicBody) Read([]byte) (int, error) {
	p.t.Error("the body was read")
	return 0, io.EOF
}

func TestNoBodyReadBeforeSignature(t *testing.T) {
	k := kit()
	other := boardtest.DeriveKeys(bytes.Repeat([]byte{7}, 16))
	other.ID = k.ID
	for _, method := range []string{"GET", "DELETE"} {
		d := newDirect(t)
		d.seed(1, 1)
		now := d.clk.Now().Unix()
		cases := map[string]string{
			"bad signature": boardtest.AuthHeader(other, method, now, nil, false),
			"skewed":        boardtest.AuthHeader(k, method, now+500, nil, false),
			"malformed":     "nope",
		}
		for name, auth := range cases {
			r := httptest.NewRequest(method, "/board", panicBody{t})
			r.ContentLength = 0 // a bodyless request: the body is refused earlier
			r.RemoteAddr = "192.0.2.7:1"
			r.Header.Set("Authorization", auth)
			rec := deadlineRecorder{httptest.NewRecorder()}
			d.rt.ServeHTTP(rec, r)
			if rec.Code < 400 || rec.Code > 401 {
				t.Errorf("%s %s: status %d", method, name, rec.Code)
			}
		}
		// An unknown board on GET and DELETE answers 404 without a read.
		d2 := newDirect(t)
		r := httptest.NewRequest(method, "/board", panicBody{t})
		r.ContentLength = 0
		r.RemoteAddr = "192.0.2.7:1"
		r.Header.Set("Authorization", d2.sign(method, nil, false))
		rec := deadlineRecorder{httptest.NewRecorder()}
		d2.rt.ServeHTTP(rec, r)
		if rec.Code != 404 {
			t.Errorf("%s unknown id: status %d", method, rec.Code)
		}
	}
}

// countingBody counts the bytes the handler pulled from the connection.
type countingBody struct {
	io.ReadCloser
	n *atomic.Int64
}

func (c countingBody) Read(p []byte) (int, error) {
	n, err := c.ReadCloser.Read(p)
	c.n.Add(int64(n))
	return n, err
}

// rawServer serves the board API (fake store) through server.NewHandler, with
// a middleware that counts body bytes read.
func rawServer(t *testing.T, d *direct, extra ...func(*board.Deps)) (addr string, read *atomic.Int64) {
	t.Helper()
	read = new(atomic.Int64)
	deps := board.Deps{Store: d.st, Altcha: newAltcha(t), Log: logger.NopPtr(), Now: d.clk.Now, MaxBoards: 100}
	for _, f := range extra {
		f(&deps)
	}
	h := board.New(deps)
	counter := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil {
				r.Body = countingBody{r.Body, read}
			}
			next.ServeHTTP(w, r)
		})
	}
	srv := httptest.NewServer(server.NewHandler(server.Deps{Log: logger.NopPtr(), APIMiddleware: counter}, h.Routes()))
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().String(), read
}

func rawRequest(t *testing.T, addr, head string) (*bufio.Reader, net.Conn) {
	t.Helper()
	c, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if _, err := io.WriteString(c, head); err != nil {
		t.Fatal(err)
	}
	return bufio.NewReader(c), c
}

func TestNoBodyReadBeforeSignatureOverTheWire(t *testing.T) {
	for _, method := range []string{"GET", "DELETE", "PUT"} {
		t.Run(method, func(t *testing.T) {
			d := newDirect(t)
			d.seed(1, 1)
			addr, read := rawServer(t, d)
			k := kit()
			bad := boardtest.AuthHeader(boardtest.DeriveKeys(bytes.Repeat([]byte{7}, 16)), method, d.clk.Now().Unix(), nil, false)
			bad = strings.Replace(bad, boardtest.DeriveKeys(bytes.Repeat([]byte{7}, 16)).ID.String(), k.ID.String(), 1)
			head := method + " /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: " + bad +
				"\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n1000\r\n"
			br, c := rawRequest(t, addr, head)
			_ = c.SetReadDeadline(time.Now().Add(time.Second))
			resp, err := http.ReadResponse(br, nil)
			if err != nil {
				t.Fatalf("no answer within 1 s: %v", err)
			}
			defer resp.Body.Close()
			// GET and DELETE refuse the body before the signature is looked at.
			want := 401
			if method != "PUT" {
				want = 400
			}
			if resp.StatusCode != want {
				t.Fatalf("status = %d, want %d", resp.StatusCode, want)
			}
			if n := read.Load(); n != 0 {
				t.Fatalf("%d body bytes read", n)
			}
		})
	}
}

func TestDeclaredOversizeIs413(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	addr, read := rawServer(t, d)
	for _, tc := range []struct {
		method string
		length int
	}{{"PUT", 10485760}, {"PUT", 768<<10 + 1}, {"GET", 16385}, {"DELETE", 16385}} {
		head := fmt.Sprintf("%s /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n",
			tc.method, d.sign(tc.method, nil, false), tc.length)
		br, c := rawRequest(t, addr, head)
		_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("%s %d: %v", tc.method, tc.length, err)
		}
		var b httperr.Body
		_ = json.NewDecoder(resp.Body).Decode(&b)
		resp.Body.Close()
		if resp.StatusCode != 413 || b.Code != httperr.CodeTooLarge {
			t.Fatalf("%s %d: %d %q", tc.method, tc.length, resp.StatusCode, b.Code)
		}
	}
	if n := read.Load(); n != 0 {
		t.Fatalf("%d body bytes read", n)
	}
}

func envelopeOf(t *testing.T, rec *httptest.ResponseRecorder) board.Envelope {
	t.Helper()
	var e board.Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatalf("%q: %v", rec.Body, err)
	}
	return e
}

func TestGetEnvelopeAndETag(t *testing.T) {
	d := newDirect(t)
	d.seed(3, 0xab)
	rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)
	if rec.Code != 200 {
		t.Fatalf("status = %d %s", rec.Code, rec.Body)
	}
	e := envelopeOf(t, rec)
	if e.V != 1 || e.Ver != 3 || e.N != b64(bytes.Repeat([]byte{0xab}, 12)) || e.Ct != b64(bytes.Repeat([]byte{0xab}, 32)) {
		t.Fatalf("envelope = %+v", e)
	}
	if got, want := rec.Header().Get("ETag"), `"3.`+e.N+`"`; got != want {
		t.Fatalf("etag = %q, want %q", got, want)
	}
	if len(e.N) != 16 {
		t.Fatalf("n has %d characters", len(e.N))
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("cache-control")
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("content-type = %q", ct)
	}
}

func TestGetNotModified(t *testing.T) {
	d := newDirect(t)
	d.seed(3, 0xab)
	n := b64(bytes.Repeat([]byte{0xab}, 12))
	other := b64(bytes.Repeat([]byte{0xcd}, 12))
	get := func(inm ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/board", nil)
		r.RemoteAddr = "192.0.2.7:1"
		r.Header.Set("Authorization", d.sign("GET", nil, false))
		for _, v := range inm {
			r.Header.Add("If-None-Match", v)
		}
		rec := deadlineRecorder{httptest.NewRecorder()}
		d.rt.ServeHTTP(rec, r)
		return rec.ResponseRecorder
	}
	d.st.Reset()
	rec := get(`"3.` + n + `"`)
	if rec.Code != 304 || rec.Body.Len() != 0 || rec.Header().Get("ETag") != `"3.`+n+`"` {
		t.Fatalf("304 expected: %d %q etag %q", rec.Code, rec.Body, rec.Header().Get("ETag"))
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("304 without no-store")
	}
	for _, c := range d.st.Calls() {
		if c == "Read" {
			t.Fatal("a 304 read the ciphertext")
		}
	}
	for _, v := range []string{`"3"`, `"2.` + n + `"`, `"3.` + other + `"`, `W/"3.` + n + `"`, `*`, `"3.` + n + `", "4.` + n + `"`, `3.` + n, ``, `"3.` + n + `" `} {
		if rec := get(v); rec.Code != 200 {
			t.Errorf("If-None-Match %q: status %d", v, rec.Code)
		}
	}
	if rec := get(`"3.`+n+`"`, `"3.`+n+`"`); rec.Code != 200 {
		t.Errorf("two header lines: status %d", rec.Code)
	}
}

func TestGetSameVerOtherNonceIs200(t *testing.T) {
	d := newDirect(t)
	d.seed(3, 0xab)
	old := board.ETag(3, bytes.Repeat([]byte{0xab}, 12))
	get := func(inm string) *httptest.ResponseRecorder {
		return d.do("GET", "/board", d.sign("GET", nil, false), nil, map[string]string{"If-None-Match": inm})
	}
	if rec := get(old); rec.Code != 304 {
		t.Fatalf("before the restore: %d", rec.Code)
	}
	// A restore puts back a row with the same ver and other content.
	d.st.Seed(kit().ID, kit().Pub, board.Record{Ver: 3, Nonce: bytes.Repeat([]byte{0xcd}, 12), Ct: bytes.Repeat([]byte{0xcd}, 32)}, 20000)
	rec := get(old)
	if rec.Code != 200 {
		t.Fatalf("old validator after the restore: %d", rec.Code)
	}
	e := envelopeOf(t, rec)
	if e.N != b64(bytes.Repeat([]byte{0xcd}, 12)) || rec.Header().Get("ETag") != `"3.`+e.N+`"` {
		t.Fatalf("envelope %+v etag %q", e, rec.Header().Get("ETag"))
	}
	if rec := get(rec.Header().Get("ETag")); rec.Code != 304 {
		t.Fatalf("new validator: %d", rec.Code)
	}
}

func TestGetETagComesFromTheRecordRead(t *testing.T) {
	// A PUT lands between Header and Read: the 200's ETag must describe the
	// body it sits on (ver 4), never the header row's (ver 3).
	d := newDirect(t)
	d.seed(3, 0xab)
	d.st.readHook = func() {
		d.st.Seed(kit().ID, kit().Pub, board.Record{Ver: 4, Nonce: bytes.Repeat([]byte{0xee}, 12), Ct: bytes.Repeat([]byte{0xee}, 32)}, 20000)
	}
	rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)
	e := envelopeOf(t, rec)
	if e.Ver != 4 || rec.Header().Get("ETag") != `"4.`+e.N+`"` {
		t.Fatalf("etag %q, envelope %+v", rec.Header().Get("ETag"), e)
	}
}

// A bodyless GET still carries d = SHA-256 of the empty body.
func TestGetDigestOfTheEmptyBodyChecked(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	wantErr(t, d.do("GET", "/board", d.sign("GET", []byte("x"), false), nil, nil), 400, httperr.CodeInvalid)
	if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestDeleteRemovesRow(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	rec := d.do("DELETE", "/board", d.sign("DELETE", nil, false), nil, nil)
	if rec.Code != 204 || rec.Body.Len() != 0 || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("delete = %d %q", rec.Code, rec.Body)
	}
	if _, ok := d.st.Row(kit().ID); ok {
		t.Fatal("row survived")
	}
	wantErr(t, d.do("DELETE", "/board", d.sign("DELETE", nil, false), nil, nil), 404, httperr.CodeNotFound)
}

func TestDeleteLosingRaceIs404(t *testing.T) {
	st := &raceDeleteStore{fakeStore: newFakeStore()}
	d := newDirect(t, func(dp *board.Deps) { dp.Store = st })
	k := kit()
	st.Seed(k.ID, k.Pub, board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 32)}, 20000)
	wantErr(t, d.do("DELETE", "/board", d.sign("DELETE", nil, false), nil, nil), 404, httperr.CodeNotFound)
}

type raceDeleteStore struct{ *fakeStore }

func (s *raceDeleteStore) Delete(context.Context, board.ID) (bool, error) { return false, nil }

// GET and DELETE carry no body: one that is announced is refused with 400
// invalid before the signature, nothing is read, and the connection is not
// held for it (the server's Connection: close releases it at once). Bodyless
// signed GET and DELETE keep working: TestGetEnvelopeAndETag,
// TestDeleteRemovesRow and TestGetDeleteIgnoreContentType.
func TestGetAndDeleteRefuseABody(t *testing.T) {
	cases := map[string]string{
		"stalled content-length": "Content-Length: 100\r\n\r\n0123456789",
		"chunked":                "Transfer-Encoding: chunked\r\n\r\n5\r\nabcde\r\n",
		"chunked and stalled":    "Transfer-Encoding: chunked\r\n\r\n64\r\n0123456789",
	}
	for _, method := range []string{"GET", "DELETE"} {
		for name, tail := range cases {
			t.Run(method+" "+name, func(t *testing.T) {
				d := newDirect(t)
				d.seed(1, 1)
				var reads atomic.Int64
				d.st.readHook = func() { reads.Add(1) }
				addr, read := rawServer(t, d)
				head := method + " /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: " + d.sign(method, nil, false) + "\r\n" + tail
				br, c := rawRequest(t, addr, head)
				start := time.Now()
				_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
				resp, err := http.ReadResponse(br, nil)
				if err != nil {
					t.Fatalf("no answer while the body is held back: %v", err)
				}
				var b httperr.Body
				_ = json.NewDecoder(resp.Body).Decode(&b)
				resp.Body.Close()
				if resp.StatusCode != 400 || b.Code != httperr.CodeInvalid || b.Message != httperr.MsgInvalid {
					t.Fatalf("answer = %d %+v", resp.StatusCode, b)
				}
				if el := time.Since(start); el > time.Second {
					t.Fatalf("the answer took %v", el)
				}
				// The handler does not keep the connection: the server closes it.
				_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
				if _, err := br.ReadByte(); err == nil {
					t.Fatal("the connection stayed open")
				} else if ne := net.Error(nil); errors.As(err, &ne) && ne.Timeout() {
					t.Fatal("the connection is still held")
				}
				if n := read.Load(); n != 0 {
					t.Fatalf("%d body bytes read", n)
				}
				if reads.Load() != 0 {
					t.Fatal("the board was read")
				}
				if _, ok := d.st.Row(kit().ID); !ok {
					t.Fatal("the board is gone")
				}
			})
		}
	}
}

func TestGetDeleteIgnoreContentType(t *testing.T) {
	for _, ct := range []string{"text/plain", "application/json", ""} {
		d := newDirect(t)
		d.seed(1, 1)
		h := map[string]string{}
		if ct != "" {
			h["Content-Type"] = ct
		}
		if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, h); rec.Code != 200 {
			t.Errorf("GET with %q: %d", ct, rec.Code)
		}
		if rec := d.do("DELETE", "/board", d.sign("DELETE", nil, false), nil, h); rec.Code != 204 {
			t.Errorf("DELETE with %q: %d", ct, rec.Code)
		}
	}
}

func TestReadDeadlineUnsupportedIs503(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	r := httptest.NewRequest("GET", "/board", panicBody{t})
	r.ContentLength = 0
	r.RemoteAddr = "192.0.2.7:1"
	r.Header.Set("Authorization", d.sign("GET", nil, false))
	rec := httptest.NewRecorder() // no SetReadDeadline
	d.rt.ServeHTTP(rec, r)
	wantErr(t, rec, 503, httperr.CodeUnavailable)
	if rec.Header().Get("Retry-After") != "5" {
		t.Fatalf("retry-after = %q", rec.Header().Get("Retry-After"))
	}
	if !strings.Contains(d.log.String(), "board request failed") {
		t.Fatalf("log = %q", d.log)
	}
}

func TestDateHeaderOnEveryResponse(t *testing.T) {
	d := newDirect(t)
	d.seed(3, 0xab)
	addr, _ := rawServer(t, d)
	n := b64(bytes.Repeat([]byte{0xab}, 12))
	do := func(method, auth, inm string) *http.Response {
		req, _ := http.NewRequest(method, "http://"+addr+"/api/v1/board", nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		if inm != "" {
			req.Header.Set("If-None-Match", inm)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}
	good := d.sign("GET", nil, false)
	unknown := boardtest.AuthHeader(boardtest.DeriveKeys(bytes.Repeat([]byte{5}, 16)), "GET", d.clk.Now().Unix(), nil, false)
	resps := map[int]*http.Response{
		200: do("GET", good, ""),
		304: do("GET", good, `"3.`+n+`"`),
		401: do("GET", d.sign("GET", nil, false)[:0]+strings.Replace(good, "sig=", "sig=A", 1), ""),
		404: do("GET", unknown, ""),
	}
	// 429 from the challenge limiter.
	for range 31 {
		resp, err := http.Get("http://" + addr + "/api/v1/altcha/challenge")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode == 429 {
			resps[429] = resp
			break
		}
	}
	for want, resp := range resps {
		if want == 401 && resp.StatusCode != 400 && resp.StatusCode != 401 {
			t.Errorf("status %d", resp.StatusCode)
			continue
		} else if want != 401 && resp.StatusCode != want {
			t.Errorf("want %d got %d", want, resp.StatusCode)
			continue
		}
		date, err := http.ParseTime(resp.Header.Get("Date"))
		if err != nil || time.Since(date).Abs() > 2*time.Second {
			t.Errorf("%d: Date %q (%v)", resp.StatusCode, resp.Header.Get("Date"), err)
		}
	}
	if resps[429] == nil {
		t.Error("never rate limited")
	}
}

func TestGetDuringConnectionHeldByWriter(t *testing.T) {
	st, err := storage.Open(t.Context(), t.TempDir()+"/prune.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	clk := newClock()
	k := kit()
	err = st.Create(t.Context(), board.NewRecord{ID: k.ID, PublicKey: k.Pub,
		Record: board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 64)}, Day: 1}, 10)
	if err != nil {
		t.Fatal(err)
	}
	h := board.New(board.Deps{Store: st, Now: clk.Now, MaxBoards: 10})
	inWrite := make(chan struct{})
	release := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		r := httptest.NewRequest("GET", "/api/v1/board", nil)
		r.RemoteAddr = "192.0.2.7:1"
		r.Header.Set("Authorization", boardtest.AuthHeader(k, "GET", clk.Now().Unix(), nil, false))
		w := &blockingWriter{failWriter: failWriter{h: http.Header{}}, in: inWrite, release: release}
		rt := chiRouter(h)
		rt.ServeHTTP(w, r)
	}()
	select {
	case <-inWrite:
	case <-time.After(5 * time.Second):
		t.Fatal("the GET never reached its write")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if n, err := st.Count(ctx); err != nil || n != 1 {
		t.Fatalf("count while a response is being written = %d, %v", n, err)
	}
	close(release)
	<-done
}

type blockingWriter struct {
	failWriter
	in      chan struct{}
	release chan struct{}
	once    sync.Once
}

func (w *blockingWriter) Write(p []byte) (int, error) {
	w.once.Do(func() { close(w.in) })
	<-w.release
	return len(p), nil
}

func TestTransferGate(t *testing.T) {
	proxies := prefixes(t, "127.0.0.0/8")
	d := newDirect(t, func(dp *board.Deps) { dp.Proxies = proxies })
	d.seed(1, 1)
	addr, _ := rawServer(t, d, func(dp *board.Deps) { dp.Proxies = proxies })
	gate := make(chan struct{})
	var inRead atomic.Int64
	d.st.readHook = func() { inRead.Add(1); <-gate }

	get := func(xff string) int {
		req, _ := http.NewRequest("GET", "http://"+addr+"/api/v1/board", nil)
		req.Header.Set("Authorization", d.sign("GET", nil, false))
		req.Header.Set("X-Forwarded-For", xff)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Error(err)
			return 0
		}
		defer resp.Body.Close()
		if resp.StatusCode == 503 && resp.Header.Get("Retry-After") != "1" {
			t.Errorf("Retry-After = %q", resp.Header.Get("Retry-After"))
		}
		return resp.StatusCode
	}
	var wg sync.WaitGroup
	hold := func(xff string) {
		wg.Go(func() { get(xff) })
	}
	waitHeld := func(n int64) {
		deadline := time.Now().Add(5 * time.Second)
		for inRead.Load() < n {
			if time.Now().After(deadline) {
				t.Fatalf("only %d transfers in flight", inRead.Load())
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	// Two from one IP; the third from that IP is refused, another IP is not.
	hold("198.51.100.1")
	hold("198.51.100.1")
	waitHeld(2)
	if got := get("198.51.100.1"); got != 503 {
		t.Fatalf("third from one IP = %d", got)
	}
	// Fill the instance: 8 held in total across 4 IPs.
	hold("198.51.100.2")
	hold("198.51.100.2")
	hold("198.51.100.3")
	hold("198.51.100.3")
	hold("198.51.100.4")
	hold("198.51.100.4")
	waitHeld(8)
	if got := get("198.51.100.5"); got != 503 {
		t.Fatalf("ninth overall = %d", got)
	}
	close(gate)
	wg.Wait()
	d.st.readHook = nil
	if got := get("198.51.100.5"); got != 200 {
		t.Fatalf("after release = %d", got)
	}
	if got := get("198.51.100.1"); got != 200 {
		t.Fatalf("freed IP = %d", got)
	}
}

func TestSlotReleasedOnDisconnect(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	for range 5 { // far more than the 2 slots per IP
		r := httptest.NewRequest("GET", "/board", nil)
		r.RemoteAddr = "192.0.2.7:1"
		r.Header.Set("Authorization", d.sign("GET", nil, false))
		func() {
			defer func() {
				v := recover()
				if v == nil {
					t.Error("no failed-write panic")
					return
				}
				if _, ok := httperr.IsWriteFailure(v); !ok {
					t.Errorf("panic = %v", v)
				}
			}()
			d.rt.ServeHTTP(&failWriter{h: http.Header{}}, r)
		}()
	}
	if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatalf("slot leaked: %d", rec.Code)
	}
}

func TestSweeperBoundsMaps(t *testing.T) {
	d := newDirect(t, func(dp *board.Deps) { dp.Altcha = newAltcha(t); dp.Proxies = prefixes(t, "192.0.2.0/24") })
	for i := range 200 {
		d.do("GET", "/altcha/challenge", "", nil, map[string]string{"X-Forwarded-For": fmt.Sprintf("198.51.%d.%d", i/250, i%250+1)})
	}
	if n := board.ChallengeKeys(d.h); n != 200 {
		t.Fatalf("tracked = %d", n)
	}
	d.h.Sweep()
	if n := board.ChallengeKeys(d.h); n != 200 {
		t.Fatalf("a live window was swept: %d", n)
	}
	d.clk.Advance(2 * time.Minute)
	d.h.Sweep()
	if n := board.ChallengeKeys(d.h); n != 0 {
		t.Fatalf("after the window: %d", n)
	}
}

func TestRunSweeperStopsOnCancel(t *testing.T) {
	d := newDirect(t)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { d.h.RunSweeper(ctx, time.Millisecond); close(done) }()
	time.Sleep(10 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("sweeper did not stop")
	}
}

// A message that names a delay must agree with the Retry-After beside it.
func TestRetryMessagesMatchRetryAfter(t *testing.T) {
	msg := func(rec *httptest.ResponseRecorder) string { return errBody(t, rec).Message }

	// Gate: Retry-After 1.
	d := newDirect(t)
	d.seed(1, 1)
	var holds []func()
	for range board.TransfersPerIP {
		rel, ok := board.AcquireForTest(d.h, ip("192.0.2.7"))
		if !ok {
			t.Fatal("could not hold a slot")
		}
		holds = append(holds, rel)
	}
	rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)
	wantErr(t, rec, 503, httperr.CodeUnavailable)
	if rec.Header().Get("Retry-After") != "1" || msg(rec) != httperr.MsgBusy || !strings.Contains(msg(rec), "moment") {
		t.Fatalf("busy: %q %q", rec.Header().Get("Retry-After"), msg(rec))
	}
	for _, r := range holds {
		r()
	}

	// Store fault: Retry-After 5.
	d.st.fail["Header"] = errors.New("x")
	rec = d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)
	if rec.Header().Get("Retry-After") != "5" || strings.Contains(msg(rec), "minute") {
		t.Fatalf("fault: %q %q", rec.Header().Get("Retry-After"), msg(rec))
	}

	// Proof store down: Retry-After 60.
	d2 := newDirect(t, withAltcha(failingAltcha{errors.New("x")}))
	rec = d2.put(putBody(t, 0, 1, 64, 1, "p"), true)
	if rec.Header().Get("Retry-After") != "60" || !strings.Contains(msg(rec), "minute") {
		t.Fatalf("proof store: %q %q", rec.Header().Get("Retry-After"), msg(rec))
	}

	// Hourly limits never promise "a moment".
	d3 := newDirect(t)
	d3.seed(1, 1)
	board.ChargeCommitted(d3.h, kit().ID, board.CommittedPerHour)
	rec = d3.put(putBody(t, 1, 2, 64, 1, ""), false)
	wantErr(t, rec, 429, httperr.CodeRateLimited)
	if rec.Header().Get("Retry-After") != "3600" || strings.Contains(msg(rec), "moment") {
		t.Fatalf("429: %q %q", rec.Header().Get("Retry-After"), msg(rec))
	}
}

// The real handler set-up keeps the TCP peer as the client: X-Forwarded-For is
// read by the resolver and nowhere else (chimux's RealIP would copy it into
// RemoteAddr). 30 challenges a minute per address: an untrusted peer that
// rotates the header stays in one bucket, a trusted proxy's forwarded
// addresses each get their own.
func TestForwardedForOnlyCountsFromATrustedPeer(t *testing.T) {
	rotate := func(t *testing.T, proxies string) (limited int) {
		t.Helper()
		d := newDirect(t)
		var trusted []netip.Prefix
		if proxies != "" {
			trusted = prefixes(t, proxies)
		}
		addr, _ := rawServer(t, d, func(dp *board.Deps) { dp.Proxies = trusted })
		for i := range 35 {
			req, _ := http.NewRequest("GET", "http://"+addr+"/api/v1/altcha/challenge", nil)
			req.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d", i+1))
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusTooManyRequests {
				limited++
			}
		}
		return limited
	}
	if n := rotate(t, ""); n != 5 {
		t.Fatalf("untrusted peer: %d of 35 limited, want 5 (the header chose the key)", n)
	}
	if n := rotate(t, "127.0.0.0/8"); n != 0 {
		t.Fatalf("trusted proxy: %d of 35 limited, want 0 (forwarded addresses own their buckets)", n)
	}
}
