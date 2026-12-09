package board_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	lib "github.com/altcha-org/altcha-lib-go/v2"
	"github.com/goccy/go-json"
	"github.com/meysam81/x/altcha"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/storage"
)

// proof solves a fresh challenge and returns the payload a client submits.
func proof(t testing.TB, svc *altcha.Service) string {
	t.Helper()
	ch, err := svc.NewChallenge()
	if err != nil {
		t.Fatal(err)
	}
	sol, err := lib.SolveChallenge(lib.SolveChallengeOptions{Challenge: ch, DeriveKey: lib.DeriveKeyPBKDF2(), Timeout: time.Minute})
	if err != nil || sol == nil {
		t.Fatalf("solve: %v", err)
	}
	b, err := json.Marshal(lib.Payload{Challenge: ch, Solution: *sol})
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(b)
}

func putBody(t testing.TB, baseVer, ver int64, ctLen int, fill byte, proof string) []byte {
	t.Helper()
	b, err := json.Marshal(board.PutRequest{
		BaseVer: baseVer,
		Envelope: &board.Envelope{V: 1, Ver: ver, N: b64(bytes.Repeat([]byte{fill}, 12)),
			Ct: b64(bytes.Repeat([]byte{fill}, ctLen))},
		Altcha: proof,
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// kitN is the n-th distinct board identity.
func kitN(n int) boardtest.Keys {
	s := make([]byte, 16)
	s[0], s[1], s[2] = 0x40, byte(n>>8), byte(n)
	return boardtest.DeriveKeys(s)
}

// putAs sends a signed PUT of body as k. Content-Type defaults to JSON; an
// empty header value drops it.
func (d *direct) putAs(k boardtest.Keys, body []byte, withKey bool, hdr map[string]string) *httptest.ResponseRecorder {
	d.t.Helper()
	h := map[string]string{"Content-Type": "application/json"}
	for a, b := range hdr {
		h[a] = b
	}
	auth := boardtest.AuthHeader(k, "PUT", d.clk.Now().Unix(), body, withKey)
	return d.do("PUT", "/board", auth, bytes.NewReader(body), h)
}

func (d *direct) put(body []byte, withKey bool) *httptest.ResponseRecorder {
	d.t.Helper()
	return d.putAs(kit(), body, withKey, nil)
}

func putVer(t *testing.T, rec *httptest.ResponseRecorder) int64 {
	t.Helper()
	var r board.PutResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil {
		t.Fatalf("%q: %v", rec.Body, err)
	}
	return r.Ver
}

func conflictOf(t *testing.T, rec *httptest.ResponseRecorder) board.ConflictBody {
	t.Helper()
	var c board.ConflictBody
	if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
		t.Fatalf("%q: %v", rec.Body, err)
	}
	return c
}

func realStore(t testing.TB) *storage.Store {
	t.Helper()
	st, err := storage.Open(t.Context(), t.TempDir()+"/prune.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestCreateHappyPath(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	rec := d.put(putBody(t, 0, 1, 64, 7, proof(t, svc)), true)
	if rec.Code != 201 || putVer(t, rec) != 1 {
		t.Fatalf("create = %d %s", rec.Code, rec.Body)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("cache-control")
	}
	r, ok := d.st.Row(kit().ID)
	if !ok || r.Ver != 1 || !bytes.Equal(r.Ct, bytes.Repeat([]byte{7}, 64)) || !bytes.Equal(r.Nonce, bytes.Repeat([]byte{7}, 12)) {
		t.Fatalf("row = %+v, %v", r, ok)
	}
	if !bytes.Equal(d.st.rows[kit().ID].pub, kit().Pub) {
		t.Fatal("stored key is not k")
	}
	today := d.clk.Now().Unix() / 86400
	if d.st.rows[kit().ID].seen != today || d.st.rows[kit().ID].birth != today {
		t.Fatalf("days = %d/%d, want %d", d.st.rows[kit().ID].birth, d.st.rows[kit().ID].seen, today)
	}
}

func TestCreateOrder(t *testing.T) {
	svc := newAltcha(t)
	st := newFakeStore()
	rec := &recAltcha{inner: svc, st: st}
	d := newDirect(t, withStore(st), withAltcha(rec))
	d.st = st
	if r := d.put(putBody(t, 0, 1, 64, 7, proof(t, svc)), true); r.Code != 201 {
		t.Fatalf("create = %d %s", r.Code, r.Body)
	}
	want := "[Header Count Altcha.Verify Create]"
	if got := fmt.Sprint(st.Calls()); got != want {
		t.Fatalf("calls = %s, want %s", got, want)
	}

	// The digest is checked before the body is parsed: a wrong digest with a
	// body that would be 413 is 400, and Verify never ran.
	d2 := newDirect(t, withAltcha(&recAltcha{inner: svc, st: newFakeStore()}))
	big := putBody(t, 0, 1, board.MaxCt+1, 1, "x")
	auth := boardtest.AuthHeader(kit(), "PUT", d2.clk.Now().Unix(), []byte("something else"), true)
	r := d2.do("PUT", "/board", auth, bytes.NewReader(big), map[string]string{"Content-Type": "application/json"})
	wantErr(t, r, 400, httperr.CodeInvalid)

	// parsePut checks run before the proof is verified.
	a3 := &recAltcha{inner: svc, st: newFakeStore()}
	d3 := newDirect(t, withAltcha(a3))
	wantErr(t, d3.put(putBody(t, 0, 0, 64, 1, "not a proof"), true), 400, httperr.CodeInvalid)
	wantErr(t, d3.put(putBody(t, 5, 1, 64, 1, "not a proof"), true), 400, httperr.CodeInvalid)
	if a3.n.Load() != 0 {
		t.Fatal("proof verified before the body checks")
	}

	// The signature comes before any body read.
	d4 := newDirect(t, withAltcha(svc))
	other := boardtest.DeriveKeys(bytes.Repeat([]byte{9}, 16))
	bad := boardtest.AuthHeader(other, "PUT", d4.clk.Now().Unix(), nil, true)
	bad = strings.Replace(bad, other.ID.String(), kit().ID.String(), 1)
	req := httptest.NewRequest("PUT", "/board", panicBody{t})
	req.RemoteAddr = "192.0.2.7:1"
	req.Header.Set("Authorization", bad)
	req.Header.Set("Content-Type", "application/json")
	rr := deadlineRecorder{httptest.NewRecorder()}
	d4.rt.ServeHTTP(rr, req)
	wantErr(t, rr.ResponseRecorder, 401, httperr.CodeUnauthorized)
}

func TestCreateRefusals(t *testing.T) {
	svc := newAltcha(t)
	good := func() []byte { return putBody(t, 0, 1, 64, 7, proof(t, svc)) }
	k := kit()
	type tc struct {
		name   string
		status int
		code   httperr.Code
		do     func(d *direct) *httptest.ResponseRecorder
	}
	rows := []tc{
		{"no k", 400, httperr.CodeInvalid, func(d *direct) *httptest.ResponseRecorder { return d.put(good(), false) }},
		{"k of 31 bytes", 400, httperr.CodeInvalid, func(d *direct) *httptest.ResponseRecorder {
			body := good()
			auth := boardtest.AuthHeader(k, "PUT", d.clk.Now().Unix(), body, true)
			auth = auth[:len(auth)-1]
			return d.do("PUT", "/board", auth, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
		}},
		{"bad signature", 401, httperr.CodeUnauthorized, func(d *direct) *httptest.ResponseRecorder {
			body := good()
			auth := corruptSig(boardtest.AuthHeader(k, "PUT", d.clk.Now().Unix(), body, true))
			return d.do("PUT", "/board", auth, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
		}},
		{"signed for another method", 401, httperr.CodeUnauthorized, func(d *direct) *httptest.ResponseRecorder {
			body := good()
			auth := boardtest.AuthHeader(k, "GET", d.clk.Now().Unix(), body, true)
			return d.do("PUT", "/board", auth, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
		}},
		{"digest mismatch", 400, httperr.CodeInvalid, func(d *direct) *httptest.ResponseRecorder {
			body := good()
			auth := boardtest.AuthHeader(k, "PUT", d.clk.Now().Unix(), append([]byte(" "), body...), true)
			return d.do("PUT", "/board", auth, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
		}},
		{"baseVer 1", 400, httperr.CodeInvalid, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 1, 2, 64, 7, proof(t, svc)), true)
		}},
		{"ver 0", 400, httperr.CodeInvalid, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 0, 0, 64, 7, proof(t, svc)), true)
		}},
		{"empty altcha", 400, httperr.CodeAltcha, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 0, 1, 64, 7, ""), true)
		}},
		{"forged proof", 400, httperr.CodeAltcha, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 0, 1, 64, 7, base64.StdEncoding.EncodeToString([]byte(`{"challenge":{},"solution":{}}`))), true)
		}},
		{"garbage proof", 400, httperr.CodeAltcha, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 0, 1, 64, 7, "%%%"), true)
		}},
		{"proof from another service", 400, httperr.CodeAltcha, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 0, 1, 64, 7, proof(t, newAltcha(t))), true)
		}},
		{"proof store down", 503, httperr.CodeUnavailable, func(d *direct) *httptest.ResponseRecorder {
			return d.put(putBody(t, 0, 1, 64, 7, "anything"), true)
		}},
	}
	for _, r := range rows {
		t.Run(r.name, func(t *testing.T) {
			var a board.Altcha = svc
			if r.name == "proof store down" {
				a = failingAltcha{errors.New("store exploded")}
			}
			d := newDirect(t, withAltcha(a))
			rec := r.do(d)
			wantErr(t, rec, r.status, r.code)
			if r.status == 503 {
				if rec.Header().Get("Retry-After") != "60" {
					t.Fatalf("retry-after = %q", rec.Header().Get("Retry-After"))
				}
				if strings.Contains(rec.Body.String(), "exploded") {
					t.Fatal("error text sent")
				}
			}
			if _, ok := d.st.Row(k.ID); ok {
				t.Fatal("a row was stored")
			}
		})
	}

	t.Run("the same proof twice", func(t *testing.T) {
		d := newDirect(t, withAltcha(svc))
		p := proof(t, svc)
		if rec := d.putAs(kitN(1), putBody(t, 0, 1, 64, 1, p), true, nil); rec.Code != 201 {
			t.Fatalf("first = %d %s", rec.Code, rec.Body)
		}
		wantErr(t, d.putAs(kitN(2), putBody(t, 0, 1, 64, 1, p), true, nil), 400, httperr.CodeAltcha)
		if _, ok := d.st.Row(kitN(2).ID); ok {
			t.Fatal("second board stored")
		}
	})
}

func TestAltchaStoreFull(t *testing.T) {
	d := newDirect(t, withAltcha(failingAltcha{fmt.Errorf("verify: %w", altcha.ErrStoreFull)}))
	rec := d.put(putBody(t, 0, 1, 64, 7, "p"), true)
	wantErr(t, rec, 503, httperr.CodeUnavailable)
	if rec.Header().Get("Retry-After") != "60" {
		t.Fatalf("retry-after = %q", rec.Header().Get("Retry-After"))
	}
}

func TestPutContentType(t *testing.T) {
	svc := newAltcha(t)
	for _, ct := range []string{"text/plain", "", "application/jsonx", "json", "application/json; charset"} {
		t.Run("create "+ct, func(t *testing.T) {
			d := newDirect(t, withAltcha(svc))
			req := httptest.NewRequest("PUT", "/board", panicBody{t})
			req.RemoteAddr = "192.0.2.7:1"
			body := putBody(t, 0, 1, 64, 7, "")
			req.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), body, true))
			if ct != "" {
				req.Header.Set("Content-Type", ct)
			}
			rec := deadlineRecorder{httptest.NewRecorder()}
			d.rt.ServeHTTP(rec, req)
			wantErr(t, rec.ResponseRecorder, 415, httperr.CodeUnsupportedMediaType)
		})
		t.Run("update "+ct, func(t *testing.T) {
			d := newDirect(t)
			d.seed(1, 1)
			req := httptest.NewRequest("PUT", "/board", panicBody{t})
			req.RemoteAddr = "192.0.2.7:1"
			req.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), nil, false))
			if ct != "" {
				req.Header.Set("Content-Type", ct)
			}
			rec := deadlineRecorder{httptest.NewRecorder()}
			d.rt.ServeHTTP(rec, req)
			wantErr(t, rec.ResponseRecorder, 415, httperr.CodeUnsupportedMediaType)
		})
	}
	d := newDirect(t)
	d.seed(1, 1)
	rec := d.putAs(kit(), putBody(t, 1, 2, 64, 2, ""), false, map[string]string{"Content-Type": "application/json; charset=utf-8"})
	if rec.Code != 200 {
		t.Fatalf("json with charset = %d %s", rec.Code, rec.Body)
	}
}

func TestAltchaNotRunWhenRateLimited(t *testing.T) {
	svc := newAltcha(t)
	rec := &recAltcha{inner: svc, st: newFakeStore()}
	d := newDirect(t, withAltcha(rec), withMax(1))
	// Five attempts spend the IP's creates (each refused later on).
	for i := range 5 {
		d.putAs(kitN(i), putBody(t, 0, 1, 64, 1, "x"), true, nil)
	}
	before := rec.n.Load()
	wantErr(t, d.putAs(kitN(9), putBody(t, 0, 1, 64, 1, proof(t, svc)), true, nil), 429, httperr.CodeRateLimited)
	if rec.n.Load() != before {
		t.Fatal("proof verified for a rate-limited create")
	}
	// 507, a bad signature and a bad body never reach Verify either.
	full := &recAltcha{inner: svc, st: newFakeStore()}
	d2 := newDirect(t, withAltcha(full), withMax(1))
	d2.st.Seed(kitN(50).ID, kitN(50).Pub, board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 32)}, 1)
	wantErr(t, d2.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true), 507, httperr.CodeFull)
	d3 := newDirect(t, withAltcha(full))
	body := putBody(t, 0, 1, 64, 1, proof(t, svc))
	d3.do("PUT", "/board", corruptSig(boardtest.AuthHeader(kit(), "PUT", d3.clk.Now().Unix(), body, true)), bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
	d3.put(putBody(t, 0, 0, 64, 1, proof(t, svc)), true)
	if full.n.Load() != 0 {
		t.Fatal("proof verified although the create was refused first")
	}
}

func TestCreateRace(t *testing.T) {
	svc := newAltcha(t)
	st := realStore(t)
	d := newDirect(t, withStore(st), withAltcha(svc), withProxies(t, "192.0.2.0/24"))
	const n = 20
	bodies := make([][]byte, n)
	for i := range bodies {
		bodies[i] = putBody(t, 0, 1, 64, byte(i+1), proof(t, svc))
	}
	codes := make([]int, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			for {
				rec := d.putAs(kit(), bodies[i], true, map[string]string{"X-Forwarded-For": fmt.Sprintf("198.51.100.%d", i+1)})
				if rec.Code == 503 { // the transfer gate: a client retries
					time.Sleep(time.Millisecond)
					continue
				}
				// A loser that read the header after the winner's commit is an
				// update that lost the CAS (it may carry the winner's board);
				// one that read it before is a lost insert (no board).
				if rec.Code == 409 && strings.Contains(rec.Body.String(), `"board":`) {
					if c := conflictOf(t, rec); c.Board == nil || c.Board.Ver != 1 {
						t.Error("conflict carries a board that is not the winner's")
					}
				}
				codes[i] = rec.Code
				return
			}
		})
	}
	wg.Wait()
	created, conflicts := 0, 0
	winner := -1
	for i, c := range codes {
		switch c {
		case 201:
			created++
			winner = i
		case 409:
			conflicts++
		default:
			t.Errorf("request %d: %d", i, c)
		}
	}
	if created != 1 || conflicts != n-1 {
		t.Fatalf("created %d, conflicts %d", created, conflicts)
	}
	if c, err := st.Count(t.Context()); err != nil || c != 1 {
		t.Fatalf("count = %d, %v", c, err)
	}
	// Spec 8.1 step 4: after a 409 without a board the loser does a signed GET.
	rec := d.do("GET", "/board", boardtest.AuthHeader(kit(), "GET", d.clk.Now().Unix(), nil, false), nil, nil)
	if rec.Code != 200 {
		t.Fatalf("GET after the race = %d", rec.Code)
	}
	if e := envelopeOf(t, rec); e.N != b64(bytes.Repeat([]byte{byte(winner + 1)}, 12)) {
		t.Fatalf("envelope is not the winner's: %+v", e)
	}
}

func TestLostInsertRaceHasNoBoard(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	d.st.fail["Create"] = board.ErrExists // the row appeared after the header lookup
	rec := d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true)
	wantErr(t, rec, 409, httperr.CodeConflict)
	if strings.Contains(rec.Body.String(), `"board":`) || conflictOf(t, rec).Board != nil {
		t.Fatalf("a lost insert carried a board: %s", rec.Body)
	}
}

func TestCreateTakenIDWithOtherKey(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	d.seed(1, 1)
	attacker := boardtest.DeriveKeys(bytes.Repeat([]byte{0x77}, 16))
	attacker.ID = kit().ID // the id exists; k and the signature are the attacker's
	body := putBody(t, 0, 1, 64, 9, proof(t, svc))
	rec := d.putAs(attacker, body, true, nil)
	wantErr(t, rec, 401, httperr.CodeUnauthorized)
	if r, _ := d.st.Row(kit().ID); r.Ct[0] != 1 {
		t.Fatal("the stored board changed")
	}
}

func TestUpdateCompareAndSwap(t *testing.T) {
	st := realStore(t)
	d := newDirect(t, withStore(st), withAltcha(newAltcha(t)))
	k := kit()
	if err := st.Create(t.Context(), board.NewRecord{ID: k.ID, PublicKey: k.Pub,
		Record: board.Record{Ver: 1, Nonce: bytes.Repeat([]byte{1}, 12), Ct: bytes.Repeat([]byte{1}, 32)}, Day: 1}, 10); err != nil {
		t.Fatal(err)
	}
	rec := d.put(putBody(t, 1, 2, 64, 2, ""), false)
	if rec.Code != 200 || putVer(t, rec) != 2 {
		t.Fatalf("update = %d %s", rec.Code, rec.Body)
	}
	rec = d.put(putBody(t, 1, 2, 64, 3, ""), false)
	wantErr(t, rec, 409, httperr.CodeConflict)
	c := conflictOf(t, rec)
	if c.Board == nil || c.Board.Ver != 2 || c.Board.N != b64(bytes.Repeat([]byte{2}, 12)) || c.Board.Ct != b64(bytes.Repeat([]byte{2}, 64)) || c.Board.V != 1 {
		t.Fatalf("conflict board = %+v", c.Board)
	}
	if c.Message != httperr.MsgConflict {
		t.Fatalf("message = %q", c.Message)
	}
	// Two goroutines with the same baseVer: one wins.
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := range 2 {
		wg.Go(func() {
			for {
				r := d.put(putBody(t, 2, 3, 64, byte(10+i), ""), false)
				if r.Code == 503 {
					continue
				}
				codes[i] = r.Code
				return
			}
		})
	}
	wg.Wait()
	if (codes[0] != 200 || codes[1] != 409) && (codes[0] != 409 || codes[1] != 200) {
		t.Fatalf("codes = %v", codes)
	}
}

func TestUpdateRefusesNonIncreasingVerBeforeStore(t *testing.T) {
	for _, tc := range []struct{ base, ver int64 }{{1, 1}, {5, 3}, {9, 3}} {
		d := newDirect(t)
		k := kit()
		d.st.Seed(k.ID, k.Pub, board.Record{Ver: tc.base, Nonce: bytes.Repeat([]byte{4}, 12), Ct: bytes.Repeat([]byte{4}, 32)}, 20000)
		rec := d.put(putBody(t, tc.base, tc.ver, 64, 2, ""), false)
		wantErr(t, rec, 409, httperr.CodeConflict)
		if c := conflictOf(t, rec); c.Board == nil || c.Board.Ver != tc.base {
			t.Fatalf("base %d ver %d: board %+v", tc.base, tc.ver, c.Board)
		}
		if d.st.updates != 0 {
			t.Fatalf("base %d ver %d: Update called", tc.base, tc.ver)
		}
	}
}

func TestUpdateIgnoresKAndAltcha(t *testing.T) {
	rec := &recAltcha{inner: newAltcha(t), st: newFakeStore()}
	d := newDirect(t, withAltcha(rec))
	d.seed(1, 1)
	// k is another key, altcha is garbage: both ignored.
	body := putBody(t, 1, 2, 64, 2, "garbage")
	other := boardtest.DeriveKeys(bytes.Repeat([]byte{3}, 16))
	auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), body, true)
	auth = auth[:strings.LastIndex(auth, ", k=")] + ", k=" + b64(other.Pub)
	r := d.do("PUT", "/board", auth, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
	if r.Code != 200 {
		t.Fatalf("update = %d %s", r.Code, r.Body)
	}
	if rec.n.Load() != 0 {
		t.Fatal("proof verified on an update")
	}
	if !bytes.Equal(d.st.rows[kit().ID].pub, kit().Pub) {
		t.Fatal("k replaced the stored key")
	}
}

func TestConflictBoardOnlyAfterSignature(t *testing.T) {
	d := newDirect(t)
	d.seed(5, 5)
	o := boardtest.DeriveKeys(bytes.Repeat([]byte{3}, 16))
	o.ID = kit().ID
	body := putBody(t, 1, 2, 64, 2, "")
	rec := d.putAs(o, body, false, nil)
	wantErr(t, rec, 401, httperr.CodeUnauthorized)
	if strings.Contains(rec.Body.String(), "board") && strings.Contains(rec.Body.String(), `"ct"`) {
		t.Fatalf("board in a 401: %s", rec.Body)
	}
	if conflictOf(t, rec).Board != nil {
		t.Fatal("board in a 401")
	}
}

func TestUpdateRowDeletedMidway(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	d.st.updateLost = true
	d.st.readNotFound = true
	rec := d.put(putBody(t, 1, 2, 64, 2, ""), false)
	wantErr(t, rec, 404, httperr.CodeNotFound)
	if conflictOf(t, rec).Board != nil {
		t.Fatal("board in a 404")
	}
}

func TestUpdateStoreErrors(t *testing.T) {
	for _, name := range []string{"Update", "Read"} {
		d := newDirect(t)
		d.seed(1, 1)
		body := putBody(t, 1, 2, 64, 2, "")
		if name == "Read" {
			d.st.updateLost = true
		}
		d.st.fail[name] = errors.New("kaput")
		rec := d.put(body, false)
		wantErr(t, rec, 503, httperr.CodeUnavailable)
		if rec.Header().Get("Retry-After") != "5" {
			t.Fatalf("%s: retry-after %q", name, rec.Header().Get("Retry-After"))
		}
	}
	// Count and Create faults on the create path.
	svc := newAltcha(t)
	for _, name := range []string{"Count", "Create"} {
		d := newDirect(t, withAltcha(svc))
		d.st.fail[name] = errors.New("kaput")
		wantErr(t, d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true), 503, httperr.CodeUnavailable)
	}
	// ErrFull from Create is 507 (a concurrent create took the last slot).
	d := newDirect(t, withAltcha(svc))
	d.st.fail["Create"] = board.ErrFull
	wantErr(t, d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true), 507, httperr.CodeFull)
}

func TestSizeLimits(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	update := func(ver int64, ctLen int) []byte { return putBody(t, ver-1, ver, ctLen, 3, "") }

	// ct of exactly MaxCt is stored.
	if rec := d.put(update(2, board.MaxCt), false); rec.Code != 200 {
		t.Fatalf("MaxCt: %d %s", rec.Code, rec.Body)
	}
	if r, _ := d.st.Row(kit().ID); len(r.Ct) != board.MaxCt {
		t.Fatalf("stored %d bytes", len(r.Ct))
	}
	// One byte more is 413 and nothing changes.
	wantErr(t, d.put(update(3, board.MaxCt+1), false), 413, httperr.CodeTooLarge)
	if r, _ := d.st.Row(kit().ID); r.Ver != 2 {
		t.Fatal("an oversized ct was stored")
	}
	// A very long ct string is 413 whatever its characters.
	huge := []byte(`{"baseVer":2,"envelope":{"v":1,"ver":3,"n":"AAAAAAAAAAAAAAAA","ct":"` + strings.Repeat("A", 700000) + `"}}`)
	wantErr(t, d.put(huge, false), 413, httperr.CodeTooLarge)
	// 15 bytes is 400.
	wantErr(t, d.put(update(3, 15), false), 400, httperr.CodeInvalid)
	if rec := d.put(update(3, 16), false); rec.Code != 200 {
		t.Fatalf("16 bytes: %d %s", rec.Code, rec.Body)
	}

	// A body of exactly 768 KiB reaches the parser; one byte more is 413,
	// declared and chunked.
	pad := func(n int) []byte {
		b := putBody(t, 3, 4, 64, 3, "")
		return append(b, bytes.Repeat([]byte(" "), n-len(b))...)
	}
	if rec := d.put(pad(board.MaxPutBody), false); rec.Code != 200 {
		t.Fatalf("768 KiB: %d %s", rec.Code, rec.Body)
	}
	over := pad(board.MaxPutBody + 1)
	wantErr(t, d.put(over, false), 413, httperr.CodeTooLarge)
	auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), over, false)
	req := httptest.NewRequest("PUT", "/board", io.NopCloser(bytes.NewReader(over))) // unknown length: chunked
	req.ContentLength = -1
	req.RemoteAddr = "192.0.2.7:1"
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	rec := deadlineRecorder{httptest.NewRecorder()}
	d.rt.ServeHTTP(rec, req)
	wantErr(t, rec.ResponseRecorder, 413, httperr.CodeTooLarge)
	if r, _ := d.st.Row(kit().ID); r.Ver != 4 {
		t.Fatalf("ver = %d", r.Ver)
	}
}

func TestBodyReadTimeoutConstant(t *testing.T) {
	if board.BodyReadTimeout != 20*time.Second {
		t.Fatal(board.BodyReadTimeout)
	}
}

func TestBodyReadDeadline(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	addr, _ := rawServer(t, d, func(dp *board.Deps) { dp.BodyReadTimeout = 150 * time.Millisecond })
	trickle := func() int {
		auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), []byte("x"), false)
		head := fmt.Sprintf("PUT /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n", auth)
		br, c := rawRequest(t, addr, head)
		stop := make(chan struct{})
		defer close(stop)
		go func() {
			for {
				select {
				case <-stop:
					return
				case <-time.After(50 * time.Millisecond):
					if _, err := c.Write([]byte("a")); err != nil {
						return
					}
				}
			}
		}()
		_ = c.SetReadDeadline(time.Now().Add(time.Second))
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("no answer within 1 s: %v", err)
		}
		var b httperr.Body
		_ = json.NewDecoder(resp.Body).Decode(&b)
		resp.Body.Close()
		if b.Code != httperr.CodeInvalid {
			t.Errorf("code = %q", b.Code)
		}
		return resp.StatusCode
	}
	// More timeouts than the 2 slots per IP: each must release its slot.
	for i := range 4 {
		if got := trickle(); got != 400 {
			t.Fatalf("trickle %d = %d", i, got)
		}
	}
	good := putBody(t, 1, 2, 64, 2, "")
	if rec := d.put(good, false); rec.Code != 200 {
		t.Fatalf("after the timeouts: %d", rec.Code)
	}
	_ = good
}

func TestDigestIsOverParsedBytes(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	compact := putBody(t, 1, 2, 64, 2, "")
	var v map[string]any
	if err := json.Unmarshal(compact, &v); err != nil {
		t.Fatal(err)
	}
	pretty, err := json.MarshalIndent(v, "\n\n", "      ")
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(pretty, compact) {
		t.Fatal("test needs a body that re-marshals differently")
	}
	if rec := d.put(pretty, false); rec.Code != 200 {
		t.Fatalf("the original bytes were refused: %d %s", rec.Code, rec.Body)
	}
	// The digest of the re-marshalled form does not match the sent bytes.
	other := append([]byte(nil), compact...)
	auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), pretty, false)
	rec := d.do("PUT", "/board", auth, bytes.NewReader(other), map[string]string{"Content-Type": "application/json"})
	wantErr(t, rec, 400, httperr.CodeInvalid)
}

func TestCreatesPerIP(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	for i := range 5 {
		if rec := d.putAs(kitN(i), putBody(t, 0, 1, 64, 1, proof(t, svc)), true, nil); rec.Code != 201 {
			t.Fatalf("create %d = %d %s", i, rec.Code, rec.Body)
		}
	}
	// The sixth is 429 although its signature is wrong: the limit comes first.
	body := putBody(t, 0, 1, 64, 1, "x")
	badSig := corruptSig(boardtest.AuthHeader(kitN(77), "PUT", d.clk.Now().Unix(), body, true))
	rec := d.do("PUT", "/board", badSig, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
	wantErr(t, rec, 429, httperr.CodeRateLimited)
	if ra := rec.Header().Get("Retry-After"); ra != "3600" {
		t.Fatalf("retry-after = %q", ra)
	}
	d.clk.Advance(time.Hour)
	rec = d.do("PUT", "/board", badSig, bytes.NewReader(body), map[string]string{"Content-Type": "application/json"})
	if rec.Code == 429 {
		t.Fatal("still limited an hour later")
	}
}

func TestNoInstanceWideCreateRate(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc), withMax(1000), withProxies(t, "192.0.2.0/24"))
	for i := range 200 {
		xff := fmt.Sprintf("198.51.%d.%d", i/250, i%250+1)
		rec := d.putAs(kitN(i), putBody(t, 0, 1, 64, 1, proof(t, svc)), true, map[string]string{"X-Forwarded-For": xff})
		if rec.Code != 201 {
			t.Fatalf("create %d = %d %s", i, rec.Code, rec.Body)
		}
	}
}

func TestCreatesSpoofedXFF(t *testing.T) {
	attempt := func(d *direct, i int, xff string) int {
		return d.putAs(kitN(i), putBody(t, 0, 1, 64, 1, ""), true, map[string]string{"X-Forwarded-For": xff}).Code
	}
	// An untrusted peer rotating X-Forwarded-For stays in one bucket.
	open := newDirect(t, withAltcha(newAltcha(t)))
	for i := range 5 {
		if c := attempt(open, i, fmt.Sprintf("1.1.1.%d", i)); c != 400 {
			t.Fatalf("attempt %d = %d", i, c)
		}
	}
	if c := attempt(open, 5, "1.1.1.99"); c != 429 {
		t.Fatalf("sixth with a new header = %d", c)
	}
	// Behind a trusted proxy the rightmost untrusted entry is the bucket.
	behind := newDirect(t, withAltcha(newAltcha(t)), withProxies(t, "192.0.2.0/24"))
	for i := range 5 {
		if c := attempt(behind, i, fmt.Sprintf("9.9.9.%d, 203.0.113.9", i)); c != 400 {
			t.Fatalf("attempt %d = %d", i, c)
		}
	}
	if c := attempt(behind, 5, "9.9.9.99, 203.0.113.9"); c != 429 {
		t.Fatalf("sixth behind a proxy = %d", c)
	}
	if c := attempt(behind, 6, "203.0.113.10"); c != 400 {
		t.Fatalf("another client behind the proxy = %d", c)
	}
}

func TestBoardLimit(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc), withMax(2))
	for i := range 2 {
		if rec := d.putAs(kitN(i), putBody(t, 0, 1, 64, 1, proof(t, svc)), true, nil); rec.Code != 201 {
			t.Fatalf("create %d = %d", i, rec.Code)
		}
	}
	wantErr(t, d.putAs(kitN(2), putBody(t, 0, 1, 64, 1, proof(t, svc)), true, nil), 507, httperr.CodeFull)
	// Without k at the limit it is still 507: the count comes before k.
	wantErr(t, d.putAs(kitN(3), putBody(t, 0, 1, 64, 1, proof(t, svc)), false, nil), 507, httperr.CodeFull)
	// Updates are not affected by the limit.
	if rec := d.putAs(kitN(0), putBody(t, 1, 2, 64, 2, ""), false, nil); rec.Code != 200 {
		t.Fatalf("update at the limit = %d", rec.Code)
	}
}

func TestCommittedBytesPerHour(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	k2 := kitN(5)
	d.st.Seed(k2.ID, k2.Pub, board.Record{Ver: 1, Nonce: bytes.Repeat([]byte{1}, 12), Ct: bytes.Repeat([]byte{1}, 32)}, 20000)

	// A commit is charged: leave room for one 200-byte write, then it is over.
	board.ChargeCommitted(d.h, kit().ID, board.CommittedPerHour-200)
	if rec := d.put(putBody(t, 1, 2, 200, 2, ""), false); rec.Code != 200 {
		t.Fatalf("within the budget: %d %s", rec.Code, rec.Body)
	}
	// Over: 429 before the body is read.
	req := httptest.NewRequest("PUT", "/board", panicBody{t})
	req.RemoteAddr = "192.0.2.7:1"
	req.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), nil, false))
	req.Header.Set("Content-Type", "application/json")
	rec := deadlineRecorder{httptest.NewRecorder()}
	d.rt.ServeHTTP(rec, req)
	wantErr(t, rec.ResponseRecorder, 429, httperr.CodeRateLimited)
	if ra := rec.Header().Get("Retry-After"); ra != "3600" {
		t.Fatalf("retry-after = %q", ra)
	}
	// Another board is unaffected.
	if r := d.putAs(k2, putBody(t, 1, 2, 64, 2, ""), false, nil); r.Code != 200 {
		t.Fatalf("other board: %d", r.Code)
	}
	d.clk.Advance(time.Hour)
	if r := d.put(putBody(t, 2, 3, 64, 3, ""), false); r.Code != 200 {
		t.Fatalf("after an hour: %d %s", r.Code, r.Body)
	}
}

func TestLostCASIsNotCharged(t *testing.T) {
	d := newDirect(t)
	d.seed(5, 5)
	// 140 conflicting 512 KiB writes (about 70 MiB) would exceed the budget
	// if they were charged.
	body := putBody(t, 1, 2, board.MaxCt, 2, "")
	for i := range 140 {
		if rec := d.put(body, false); rec.Code != 409 {
			t.Fatalf("conflict %d = %d", i, rec.Code)
		}
	}
	if rec := d.put(putBody(t, 5, 6, 64, 6, ""), false); rec.Code != 200 {
		t.Fatalf("after the conflicts: %d %s", rec.Code, rec.Body)
	}
}

func TestPutBodyRefusals(t *testing.T) {
	n := b64(bytes.Repeat([]byte{1}, 12))
	ct := b64(bytes.Repeat([]byte{1}, 32))
	env := func(extra string) string {
		return `{"baseVer":1,"envelope":{` + extra + `}}`
	}
	std := func(v, nn, c string) string {
		return env(`"v":` + v + `,"ver":2,"n":"` + nn + `","ct":"` + c + `"`)
	}
	rows := map[string]string{
		"empty object":       `{}`,
		"null envelope":      `{"baseVer":1,"envelope":null}`,
		"null body":          `null`,
		"empty body":         ``,
		"array":              `[]`,
		"ver 0":              env(`"v":1,"ver":0,"n":"` + n + `","ct":"` + ct + `"`),
		"ver -1":             env(`"v":1,"ver":-1,"n":"` + n + `","ct":"` + ct + `"`),
		"ver 2^53":           env(`"v":1,"ver":9007199254740992,"n":"` + n + `","ct":"` + ct + `"`),
		"ver float":          env(`"v":1,"ver":1.5,"n":"` + n + `","ct":"` + ct + `"`),
		"ver string":         env(`"v":1,"ver":"2","n":"` + n + `","ct":"` + ct + `"`),
		"ver missing":        env(`"v":1,"n":"` + n + `","ct":"` + ct + `"`),
		"baseVer -1":         `{"baseVer":-1,"envelope":{"v":1,"ver":2,"n":"` + n + `","ct":"` + ct + `"}}`,
		"baseVer 2^53":       `{"baseVer":9007199254740992,"envelope":{"v":1,"ver":2,"n":"` + n + `","ct":"` + ct + `"}}`,
		"baseVer float":      `{"baseVer":0.5,"envelope":{"v":1,"ver":2,"n":"` + n + `","ct":"` + ct + `"}}`,
		"v 2":                std("2", n, ct),
		"v 0":                std("0", n, ct),
		"v missing":          env(`"ver":2,"n":"` + n + `","ct":"` + ct + `"`),
		"n padded":           std("1", n[:14]+"==", ct),
		"n 11 bytes":         std("1", b64(make([]byte, 11)), ct),
		"n 13 bytes":         std("1", b64(make([]byte, 13)), ct),
		"n empty":            std("1", "", ct),
		"ct plus":            std("1", n, "+"+ct[1:]),
		"ct slash":           std("1", n, "/"+ct[1:]),
		"ct padded":          std("1", n, ct+"="),
		"ct 15 bytes":        std("1", n, b64(make([]byte, 15))),
		"ct empty":           std("1", n, ""),
		"ct non canonical":   std("1", n, ct[:len(ct)-1]+"B"),
		"ct number":          env(`"v":1,"ver":2,"n":"` + n + `","ct":5`),
		"brackets":           strings.Repeat("[", 700<<10),
		"not json":           `hello`,
		"truncated escape 1": `{"envelope":{"\\`,
		"truncated escape 2": `{"\\`,
		"truncated escape 3": `{"envelope":{"C\\`,
		"truncated escape 4": `{"envelope":{"ct":"\\`,
		"truncated escape 5": "{\"\\\x1e0\\",
	}
	svc := newAltcha(t)
	for name, body := range rows {
		t.Run(name, func(t *testing.T) {
			// Update path: the stored board stays untouched.
			d := newDirect(t)
			d.seed(1, 1)
			wantErr(t, d.put([]byte(body), false), 400, httperr.CodeInvalid)
			if r, _ := d.st.Row(kit().ID); r.Ver != 1 || r.Ct[0] != 1 {
				t.Fatal("the board changed")
			}
			// Create path: nothing is stored.
			c := newDirect(t, withAltcha(svc))
			wantErr(t, c.put([]byte(body), true), 400, httperr.CodeInvalid)
			if len(c.st.rows) != 0 {
				t.Fatal("a row was stored")
			}
		})
	}
}

func TestParsePutBoundaries(t *testing.T) {
	ok := func(base, ver int64) {
		t.Helper()
		if _, rec, err := board.ParsePut(putBody(t, base, ver, 16, 1, "")); err != nil || rec.Ver != ver {
			t.Fatalf("base %d ver %d: %v", base, ver, err)
		}
	}
	ok(0, 1)
	ok(board.MaxVer-1, board.MaxVer)
	ok(board.MaxVer, board.MaxVer) // refused later by the CAS rule, not by the parser
	if _, _, err := board.ParsePut(putBody(t, 0, 1, board.MaxCt+1, 1, "")); !errors.Is(err, board.ErrTooLarge) {
		t.Fatalf("err = %v", err)
	}
	// Unknown fields are ignored.
	b := []byte(`{"baseVer":0,"extra":[1],"envelope":{"v":1,"ver":1,"n":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAA","x":1}}`)
	if _, _, err := board.ParsePut(b); err != nil {
		t.Fatalf("unknown fields: %v", err)
	}
}

func TestTransfersInFlightPut(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	proxies := prefixes(t, "127.0.0.0/8")
	addr, _ := rawServer(t, d, func(dp *board.Deps) { dp.Proxies = proxies })
	hold := func(xff string) net.Conn {
		auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), []byte("x"), false)
		head := fmt.Sprintf("PUT /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: 5000\r\nX-Forwarded-For: %s\r\n\r\nab", auth, xff)
		_, c := rawRequest(t, addr, head)
		return c
	}
	probe := func(xff string) int {
		req, _ := http.NewRequest("GET", "http://"+addr+"/api/v1/board", nil)
		req.Header.Set("Authorization", d.sign("GET", nil, false))
		req.Header.Set("X-Forwarded-For", xff)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode == 503 && resp.Header.Get("Retry-After") != "1" {
			t.Errorf("Retry-After = %q", resp.Header.Get("Retry-After"))
		}
		return resp.StatusCode
	}
	waitFor := func(xff string, want int) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for probe(xff) != want {
			if time.Now().After(deadline) {
				t.Fatalf("%s never answered %d", xff, want)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	a1, a2 := hold("198.51.100.1"), hold("198.51.100.1")
	waitFor("198.51.100.1", 503) // two PUT bodies hold both slots of that IP
	if got := probe("198.51.100.2"); got != 200 {
		t.Fatalf("another IP = %d", got)
	}
	var rest []net.Conn
	for _, xff := range []string{"198.51.100.2", "198.51.100.2", "198.51.100.3", "198.51.100.3", "198.51.100.4", "198.51.100.4"} {
		rest = append(rest, hold(xff))
	}
	waitFor("198.51.100.5", 503) // eight held: a ninth, from a fifth IP, is refused
	// A disconnect mid-upload frees the slots.
	_ = a1.Close()
	_ = a2.Close()
	waitFor("198.51.100.1", 200)
	for _, c := range rest {
		_ = c.Close()
	}
}

func TestLogsCarryNoIdentifiers(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	k := kit()
	body := putBody(t, 0, 1, 64, 7, proof(t, svc))
	auths := []string{boardtest.AuthHeader(k, "PUT", d.clk.Now().Unix(), body, true)}
	d.put(body, true)                                      // create
	d.put(putBody(t, 1, 2, 64, 8, ""), false)              // update
	d.put(putBody(t, 1, 2, 64, 9, ""), false)              // 409
	d.do("GET", "/board", "Prune-Sig bad", nil, nil)       // 400
	o := boardtest.DeriveKeys(bytes.Repeat([]byte{9}, 16)) // 401
	o.ID = k.ID
	bad := boardtest.AuthHeader(o, "GET", d.clk.Now().Unix(), nil, false)
	auths = append(auths, bad)
	d.do("GET", "/board", bad, nil, nil)
	d.st.fail["Header"] = errors.New("store down") // store failure
	d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)
	d.st.fail["Header"] = nil
	d.st.fail["Touch"] = errors.New("touch failed")
	d.clk.Advance(48 * time.Hour)
	d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)

	out := d.log.String()
	if out == "" {
		t.Fatal("nothing was logged: the test proves nothing")
	}
	forbidden := []string{k.ID.String(), "Prune-Sig", b64(k.Pub), b64(bytes.Repeat([]byte{7}, 64)), b64(bytes.Repeat([]byte{8}, 64)), "192.0.2.", b64(bytes.Repeat([]byte{7}, 12))}
	forbidden = append(forbidden, auths...)
	if w := contains(out, forbidden...); w != "" {
		t.Fatalf("log carries %q:\n%s", w, out)
	}
	_ = context.Background
}

func TestGetETagRoundTrip(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withStore(realStore(t)), withAltcha(svc))
	if rec := d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true); rec.Code != 201 {
		t.Fatalf("create = %d %s", rec.Code, rec.Body)
	}
	get := func(inm string) *httptest.ResponseRecorder {
		return d.do("GET", "/board", d.sign("GET", nil, false), nil, map[string]string{"If-None-Match": inm})
	}
	first := get("")
	tag1 := first.Header().Get("ETag")
	if first.Code != 200 || tag1 == "" {
		t.Fatalf("first GET = %d %q", first.Code, tag1)
	}
	if rec := get(tag1); rec.Code != 304 {
		t.Fatalf("GET with the ETag it was given = %d", rec.Code)
	}
	if rec := d.put(putBody(t, 1, 2, 64, 2, ""), false); rec.Code != 200 {
		t.Fatalf("update = %d %s", rec.Code, rec.Body)
	}
	second := get(tag1)
	tag2 := second.Header().Get("ETag")
	if second.Code != 200 || tag2 == tag1 || tag2 == "" {
		t.Fatalf("old tag after an update = %d, tags %q %q", second.Code, tag1, tag2)
	}
	if rec := get(tag2); rec.Code != 304 {
		t.Fatalf("new tag = %d", rec.Code)
	}
}

func FuzzParsePutBody(f *testing.F) {
	f.Add(putBody(f, 0, 1, 16, 1, ""))
	f.Add(putBody(f, 3, 9, 64, 2, "p"))
	f.Add([]byte(`{}`))
	f.Add([]byte(`{"baseVer":-1,"envelope":null}`))
	f.Add([]byte(`{"envelope":{"v":1,"ver":9007199254740992,"n":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAA"}}`))
	f.Fuzz(func(t *testing.T, b []byte) {
		req, rec, err := board.ParsePut(b)
		if err != nil {
			return
		}
		if rec.Ver < 1 || rec.Ver > board.MaxVer || len(rec.Nonce) != 12 || len(rec.Ct) < 16 || len(rec.Ct) > board.MaxCt {
			t.Fatalf("accepted %q as %+v", b, rec)
		}
		if req.BaseVer < 0 || req.BaseVer > board.MaxVer || req.Envelope == nil || req.Envelope.V != 1 {
			t.Fatalf("accepted %q with %+v", b, req)
		}
	})
}

// corruptSig keeps a header well formed but changes the first character of
// its signature, so the signature no longer verifies.
func corruptSig(h string) string {
	i := strings.Index(h, ", sig=") + len(", sig=")
	c := byte('A')
	if h[i] == 'A' {
		c = 'B'
	}
	return h[:i] + string(c) + h[i+1:]
}

func TestParserPanicIs400AndSlotIsReleased(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	d.seed(1, 1)
	board.SetParser(d.h, func([]byte) (board.PutRequest, board.Record, error) { panic("parser bug: index out of range") })
	secret := []byte(`{"baseVer":1,"envelope":{"secret-ciphertext":"c2VjcmV0"}}`)

	// More panics than the 2 slots per IP: each must give its slot back.
	for i := range 5 {
		wantErr(t, d.putAs(kit(), secret, false, nil), 400, httperr.CodeInvalid)
		_ = i
	}
	// The same address is still served, and the gate is empty for all.
	if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatalf("GET after the panics = %d: a slot leaked", rec.Code)
	}
	// The create path too: parsing comes before the proof, so a panicking
	// parser never reaches Verify.
	for range 5 {
		wantErr(t, d.putAs(kitN(3), secret, true, nil), 400, httperr.CodeInvalid)
	}
	if rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil); rec.Code != 200 {
		t.Fatalf("GET after the create panics = %d", rec.Code)
	}
	out := d.log.String()
	if !strings.Contains(out, "parser panicked") {
		t.Fatalf("the panic was not logged:\n%s", out)
	}
	if w := contains(out, "secret-ciphertext", "c2VjcmV0"); w != "" {
		t.Fatalf("log carries the body (%q)", w)
	}
}
