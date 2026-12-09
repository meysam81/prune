package board_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/goccy/go-json"
	"github.com/meysam81/x/altcha"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/cors"
	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
	"github.com/meysam81/prune/internal/server"
)

const webOrigin = "https://prune.day"

// e2e is the whole stack over a real listener: server.NewHandler, CORS,
// the board handlers and (unless a store is given) real storage and proof of
// work, on the real clock.
type e2e struct {
	t    *testing.T
	srv  *httptest.Server
	svc  *altcha.Service
	base string
}

func newE2E(t *testing.T, origin string, store board.Store) *e2e {
	t.Helper()
	if store == nil {
		store = realStore(t)
	}
	svc := newAltcha(t)
	h := board.New(board.Deps{Store: store, Altcha: svc, Log: logger.NopPtr(), MaxBoards: 100, BodyReadTimeout: 5 * time.Second})
	srv := httptest.NewServer(server.NewHandler(server.Deps{
		Log: logger.NopPtr(), APIMiddleware: cors.Middleware(origin),
	}, h.Routes()))
	t.Cleanup(srv.Close)
	return &e2e{t: t, srv: srv, svc: svc, base: srv.URL + "/api/v1"}
}

func (e *e2e) call(method, path, auth string, body []byte, hdr map[string]string) (*http.Response, []byte) {
	e.t.Helper()
	req, err := http.NewRequest(method, e.base+path, bytes.NewReader(body))
	if err != nil {
		e.t.Fatal(err)
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	if method == "PUT" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		e.t.Fatal(err)
	}
	return resp, b
}

func (e *e2e) signed(method string, body []byte, withKey bool) string {
	return boardtest.AuthHeader(kit(), method, time.Now().Unix(), body, withKey)
}

func (e *e2e) challengeProof() string {
	e.t.Helper()
	resp, _ := e.call("GET", "/altcha/challenge", "", nil, nil)
	if resp.StatusCode != 200 {
		e.t.Fatalf("challenge = %d", resp.StatusCode)
	}
	return proof(e.t, e.svc)
}

func (e *e2e) create() {
	e.t.Helper()
	body := putBody(e.t, 0, 1, 64, 1, e.challengeProof())
	resp, b := e.call("PUT", "/board", e.signed("PUT", body, true), body, nil)
	if resp.StatusCode != 201 {
		e.t.Fatalf("create = %d %s", resp.StatusCode, b)
	}
}

func TestEndToEndLifecycle(t *testing.T) {
	e := newE2E(t, "", nil)
	e.create()

	resp, b := e.call("GET", "/board", e.signed("GET", nil, false), nil, nil)
	etag := resp.Header.Get("ETag")
	if resp.StatusCode != 200 || etag == "" || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("GET = %d etag %q", resp.StatusCode, etag)
	}
	var env board.Envelope
	if err := json.Unmarshal(b, &env); err != nil || env.V != 1 || env.Ver != 1 || etag != `"1.`+env.N+`"` {
		t.Fatalf("envelope %+v etag %q (%v)", env, etag, err)
	}
	if resp, _ = e.call("GET", "/board", e.signed("GET", nil, false), nil, map[string]string{"If-None-Match": etag}); resp.StatusCode != 304 {
		t.Fatalf("GET with the ETag = %d", resp.StatusCode)
	}

	up := putBody(t, 1, 2, 64, 2, "")
	resp, b = e.call("PUT", "/board", e.signed("PUT", up, false), up, nil)
	if resp.StatusCode != 200 || !strings.Contains(string(b), `"ver":2`) {
		t.Fatalf("update = %d %s", resp.StatusCode, b)
	}
	stale := putBody(t, 1, 2, 64, 3, "")
	resp, b = e.call("PUT", "/board", e.signed("PUT", stale, false), stale, nil)
	var c board.ConflictBody
	if resp.StatusCode != 409 || json.Unmarshal(b, &c) != nil || c.Code != httperr.CodeConflict || c.Board == nil || c.Board.Ver != 2 {
		t.Fatalf("stale update = %d %s", resp.StatusCode, b)
	}
	if resp, _ = e.call("DELETE", "/board", e.signed("DELETE", nil, false), nil, nil); resp.StatusCode != 204 {
		t.Fatalf("delete = %d", resp.StatusCode)
	}
	if resp, _ = e.call("GET", "/board", e.signed("GET", nil, false), nil, nil); resp.StatusCode != 404 {
		t.Fatalf("GET after delete = %d", resp.StatusCode)
	}
}

func TestEndToEndQueryString400(t *testing.T) {
	e := newE2E(t, "", nil)
	for _, p := range []string{"/board?x=1", "/altcha/challenge?x=1", "/board?", "/altcha/challenge?"} {
		resp, b := e.call("GET", p, e.signed("GET", nil, false), nil, nil)
		var eb httperr.Body
		if resp.StatusCode != 400 || json.Unmarshal(b, &eb) != nil || eb.Code != httperr.CodeInvalid {
			t.Errorf("%s = %d %s", p, resp.StatusCode, b)
		}
	}
}

func TestEndToEndUnknownRoute(t *testing.T) {
	e := newE2E(t, "", nil)
	resp, b := e.call("GET", "/nope", "", nil, nil)
	var eb httperr.Body
	if resp.StatusCode != 404 || json.Unmarshal(b, &eb) != nil || eb.Code != httperr.CodeNotFound {
		t.Fatalf("= %d %s", resp.StatusCode, b)
	}
}

func TestEndToEndMethodNotAllowed(t *testing.T) {
	e := newE2E(t, "", nil)
	resp, b := e.call("PATCH", "/board", "", nil, nil)
	var eb httperr.Body
	if resp.StatusCode != 405 || json.Unmarshal(b, &eb) != nil || eb.Code != httperr.CodeMethodNotAllowed {
		t.Fatalf("= %d %s", resp.StatusCode, b)
	}
	allow := resp.Header.Get("Allow")
	for _, m := range []string{"GET", "PUT", "DELETE"} {
		if !strings.Contains(allow, m) {
			t.Fatalf("Allow = %q", allow)
		}
	}
}

// panicStore panics on the first store call, as a bug would.
type panicStore struct{ board.Store }

func (panicStore) Header(context.Context, board.ID) (board.Header, error) { panic("store bug") }

func TestEndToEndPanicIs500(t *testing.T) {
	e := newE2E(t, webOrigin, panicStore{})
	resp, b := e.call("GET", "/board", e.signed("GET", nil, false), nil, map[string]string{"Origin": webOrigin})
	var eb httperr.Body
	if resp.StatusCode != 500 || json.Unmarshal(b, &eb) != nil || eb.Code != httperr.CodeUnavailable {
		t.Fatalf("= %d %s", resp.StatusCode, b)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != webOrigin {
		t.Fatal("the 500 carries no CORS header")
	}
	if strings.Contains(string(b), "store bug") {
		t.Fatal("panic value leaked")
	}
}

func rawStatus(t *testing.T, addr, head string) *http.Response {
	t.Helper()
	br, c := rawRequest(t, addr, head)
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

func TestEndToEndCORS(t *testing.T) {
	cases := func(e *e2e, withOrigin bool) map[int]*http.Response {
		hdr := map[string]string{}
		if withOrigin {
			hdr["Origin"] = webOrigin
		}
		with := func(m map[string]string) map[string]string {
			out := map[string]string{}
			for k, v := range hdr {
				out[k] = v
			}
			for k, v := range m {
				out[k] = v
			}
			return out
		}
		got := map[int]*http.Response{}
		e.create()
		resp, _ := e.call("GET", "/board", e.signed("GET", nil, false), nil, hdr)
		got[200] = resp
		etag := resp.Header.Get("ETag")
		got[304], _ = e.call("GET", "/board", e.signed("GET", nil, false), nil, with(map[string]string{"If-None-Match": etag}))
		got[400], _ = e.call("GET", "/board?x=1", e.signed("GET", nil, false), nil, hdr)
		bad := corruptSig(e.signed("GET", nil, false))
		got[401], _ = e.call("GET", "/board", bad, nil, hdr)
		got[404], _ = e.call("GET", "/nope", "", nil, hdr)
		got[405], _ = e.call("PATCH", "/board", "", nil, hdr)
		head := fmt.Sprintf("GET /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Length: 16385\r\n", e.signed("GET", nil, false))
		if withOrigin {
			head += "Origin: " + webOrigin + "\r\n"
		}
		got[413] = rawStatus(t, e.srv.Listener.Addr().String(), head+"\r\n")
		for range 31 {
			if resp, _ := e.call("GET", "/altcha/challenge", "", nil, hdr); resp.StatusCode == 429 {
				got[429] = resp
				break
			}
		}
		return got
	}

	e := newE2E(t, webOrigin, nil)
	for want, resp := range cases(e, true) {
		if resp.StatusCode != want {
			t.Errorf("want %d, got %d", want, resp.StatusCode)
		}
		if resp.Header.Get("Access-Control-Allow-Origin") != webOrigin || !strings.Contains(strings.Join(resp.Header.Values("Vary"), ","), "Origin") {
			t.Errorf("%d: CORS headers missing: %v", want, resp.Header)
		}
	}
	// 503 from a failing store.
	fs := newFakeStore()
	fs.fail["Header"] = errors.New("down")
	e503 := newE2E(t, webOrigin, fs)
	resp, _ := e503.call("GET", "/board", e503.signed("GET", nil, false), nil, map[string]string{"Origin": webOrigin})
	if resp.StatusCode != 503 || resp.Header.Get("Access-Control-Allow-Origin") != webOrigin || resp.Header.Get("Retry-After") == "" {
		t.Errorf("503: %d %v", resp.StatusCode, resp.Header)
	}

	// Preflight, with and without a query string, without credentials.
	for _, path := range []string{"/board", "/board?x=1", "/nope"} {
		resp, _ := e.call("OPTIONS", path, "", nil, map[string]string{
			"Origin": webOrigin, "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "authorization"})
		if resp.StatusCode != 204 || resp.Header.Get("Access-Control-Allow-Origin") != webOrigin ||
			resp.Header.Get("Access-Control-Allow-Methods") != "GET, PUT, DELETE" ||
			resp.Header.Get("Access-Control-Allow-Credentials") != "" {
			t.Errorf("preflight %s: %d %v", path, resp.StatusCode, resp.Header)
		}
	}

	// Unset: no CORS header at all, whatever the request.
	plain := newE2E(t, "", nil)
	for want, resp := range cases(plain, true) {
		if resp.StatusCode != want {
			t.Errorf("unset: want %d, got %d", want, resp.StatusCode)
		}
		for k := range resp.Header {
			if strings.HasPrefix(k, "Access-Control-") {
				t.Errorf("unset %d: %s", want, k)
			}
		}
	}
}

func TestEndToEndDateHeader(t *testing.T) {
	e := newE2E(t, "", nil)
	e.create()
	resp200, _ := e.call("GET", "/board", e.signed("GET", nil, false), nil, nil)
	resp304, _ := e.call("GET", "/board", e.signed("GET", nil, false), nil, map[string]string{"If-None-Match": resp200.Header.Get("ETag")})
	resp401, _ := e.call("GET", "/board", corruptSig(e.signed("GET", nil, false)), nil, nil)
	resp404, _ := e.call("GET", "/nope", "", nil, nil)
	for want, resp := range map[int]*http.Response{200: resp200, 304: resp304, 401: resp401, 404: resp404} {
		if resp.StatusCode != want {
			t.Errorf("want %d got %d", want, resp.StatusCode)
		}
		date, err := http.ParseTime(resp.Header.Get("Date"))
		if err != nil || time.Since(date).Abs() > 2*time.Second {
			t.Errorf("%d: Date %q", want, resp.Header.Get("Date"))
		}
	}
}

func TestEndToEndConcurrentGetsAndPuts(t *testing.T) {
	e := newE2E(t, "", nil)
	e.create()
	const versions = 60
	fill := func(ver int) byte { return byte(ver) }
	stop := make(chan struct{})
	var wg sync.WaitGroup
	readers := 2
	for range readers {
		wg.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
				}
				resp, b := e.call("GET", "/board", e.signed("GET", nil, false), nil, nil)
				if resp.StatusCode == 503 {
					continue
				}
				if resp.StatusCode != 200 {
					t.Errorf("GET = %d %s", resp.StatusCode, b)
					return
				}
				var env board.Envelope
				if err := json.Unmarshal(b, &env); err != nil {
					t.Errorf("torn body: %v", err)
					return
				}
				ct, err1 := b64Decode(env.Ct)
				n, err2 := b64Decode(env.N)
				if err1 != nil || err2 != nil || len(ct) != 64 || len(n) != 12 {
					t.Errorf("envelope %+v", env)
					return
				}
				if want := fill(int(env.Ver)); !bytes.Equal(ct, bytes.Repeat([]byte{want}, 64)) || !bytes.Equal(n, bytes.Repeat([]byte{want}, 12)) {
					t.Errorf("ver %d does not belong with its nonce and ct", env.Ver)
					return
				}
				if resp.Header.Get("ETag") != `"`+fmt.Sprint(env.Ver)+`.`+env.N+`"` {
					t.Errorf("etag %q for %+v", resp.Header.Get("ETag"), env)
					return
				}
			}
		})
	}
	for v := 2; v <= versions; v++ {
		body := putBody(t, int64(v-1), int64(v), 64, fill(v), "")
		for {
			resp, b := e.call("PUT", "/board", e.signed("PUT", body, false), body, nil)
			if resp.StatusCode == 503 {
				continue
			}
			if resp.StatusCode != 200 {
				t.Fatalf("PUT %d = %d %s", v, resp.StatusCode, b)
			}
			break
		}
	}
	close(stop)
	wg.Wait()
}

func b64Decode(s string) ([]byte, error) { return base64.RawURLEncoding.Strict().DecodeString(s) }

func stalledOn(t *testing.T, addr, method, path, extra string) *http.Response {
	t.Helper()
	head := method + " " + path + " HTTP/1.1\r\nHost: x\r\n" + extra + "Transfer-Encoding: chunked\r\n\r\n1000\r\n"
	br, c := rawRequest(t, addr, head)
	_ = c.SetReadDeadline(time.Now().Add(time.Second))
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("%s %s: no answer within 1 s while the body stalls: %v", method, path, err)
	}
	resp.Body.Close()
	return resp
}

// A body that never arrives must not hold back the answer of any route.
func TestEndToEndStalledBodyOnOtherRoutes(t *testing.T) {
	e := newE2E(t, webOrigin, nil)
	addr := e.srv.Listener.Addr().String()
	for _, tc := range []struct {
		method, path, extra string
		status              int
	}{
		{"GET", "/api/v1/altcha/challenge", "", 200},
		{"GET", "/api/v1/version", "", 200},
		{"GET", "/api/v1/nope", "", 404},
		{"PATCH", "/api/v1/board", "", 405},
		{"OPTIONS", "/api/v1/board", "Origin: " + webOrigin + "\r\nAccess-Control-Request-Method: PUT\r\n", 204},
	} {
		if resp := stalledOn(t, addr, tc.method, tc.path, tc.extra); resp.StatusCode != tc.status {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, resp.StatusCode, tc.status)
		}
	}
}

// After a body is fully read the connection is reusable: no Connection: close.
func TestEndToEndKeepAliveAfterConsumedBody(t *testing.T) {
	e := newE2E(t, "", nil)
	e.create()
	up := putBody(t, 1, 2, 64, 2, "")
	for _, tc := range []struct {
		method string
		body   []byte
		want   int
	}{
		{"PUT", up, 200},
		{"GET", []byte("x"), 200},
		{"DELETE", []byte("x"), 204},
	} {
		req, err := http.NewRequest(tc.method, e.base+"/board", bytes.NewReader(tc.body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", e.signed(tc.method, tc.body, false))
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode != tc.want {
			t.Fatalf("%s = %d", tc.method, resp.StatusCode)
		}
		if resp.Close || resp.Header.Get("Connection") == "close" {
			t.Errorf("%s: Connection: close after a fully read body", tc.method)
		}
	}
}

// A slow but legitimate upload still gets its full window to be answered: the
// server's write timeout runs from the end of the request headers, so the
// handler restarts it once the body is in.
func TestEndToEndSlowUploadStillGetsItsAnswer(t *testing.T) {
	st := realStore(t)
	h := board.New(board.Deps{Store: st, Altcha: newAltcha(t), Log: logger.NopPtr(), MaxBoards: 10, BodyReadTimeout: 5 * time.Second})
	srv := httptest.NewUnstartedServer(server.NewHandler(server.Deps{Log: logger.NopPtr()}, h.Routes()))
	srv.Config.WriteTimeout = 500 * time.Millisecond
	srv.Start()
	t.Cleanup(srv.Close)
	k := kit()
	if err := st.Create(t.Context(), board.NewRecord{ID: k.ID, PublicKey: k.Pub,
		Record: board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 32)}, Day: 1}, 10); err != nil {
		t.Fatal(err)
	}
	body := putBody(t, 1, 2, 64, 2, "")
	head := fmt.Sprintf("PUT /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n",
		boardtest.AuthHeader(k, "PUT", time.Now().Unix(), body, false), len(body))
	br, c := rawRequest(t, srv.Listener.Addr().String(), head)
	half := len(body) / 2
	_, _ = c.Write(body[:half])
	time.Sleep(800 * time.Millisecond) // longer than the write timeout
	_, _ = c.Write(body[half:])
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("no answer after a slow upload: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("status = %d", resp.StatusCode)
	}
}
