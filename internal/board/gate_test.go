package board_test

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/server"
)

// heldUpload opens a signed update PUT whose body never completes. It holds
// one upload slot of its address until the connection closes.
func heldUpload(t *testing.T, addr, xff string, d *direct) net.Conn {
	t.Helper()
	auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), []byte("x"), false)
	head := fmt.Sprintf("PUT /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: 5000\r\nX-Forwarded-For: %s\r\n\r\nab", auth, xff)
	_, c := rawRequest(t, addr, head)
	return c
}

// probeStatus sends a complete update PUT from xff and returns its status and
// headers. A conflict (409) or a win (200) both mean "served".
func probeStatus(t *testing.T, addr, xff string, d *direct) (int, http.Header) {
	t.Helper()
	body := putBody(t, 1, 2, 64, 9, "")
	req, err := http.NewRequest("PUT", "http://"+addr+"/api/v1/board", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), body, false))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", xff)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	return resp.StatusCode, resp.Header
}

func getStatus(t *testing.T, addr, xff string, d *direct) int {
	t.Helper()
	req, _ := http.NewRequest("GET", "http://"+addr+"/api/v1/board", nil)
	req.Header.Set("Authorization", d.sign("GET", nil, false))
	req.Header.Set("X-Forwarded-For", xff)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func waitStatus(t *testing.T, want int, f func() int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for f() != want {
		if time.Now().After(deadline) {
			t.Fatalf("never answered %d", want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func proxiedServer(t *testing.T) (*direct, string) {
	t.Helper()
	d := newDirect(t)
	d.seed(1, 1)
	addr, _ := rawServer(t, d, func(dp *board.Deps) { dp.Proxies = prefixes(t, "127.0.0.0/8") })
	return d, addr
}

// The reviewer's gate attack turned around: uploads that never finish hold no
// transfer slot, so nobody else's transfer is refused.
func TestSlowUploadsDoNotStarveTransfers(t *testing.T) {
	d, addr := proxiedServer(t)
	var held []net.Conn
	for i := 1; i <= 4; i++ {
		for range 2 {
			held = append(held, heldUpload(t, addr, fmt.Sprintf("198.51.100.%d", i), d))
		}
	}
	// Wait until the uploads are in: a sixth-address PUT probe is served only
	// when its own slots are free, so poll the first address instead.
	waitStatus(t, 503, func() int { s, _ := probeStatus(t, addr, "198.51.100.1", d); return s })
	for range 3 {
		if got := getStatus(t, addr, "198.51.100.5", d); got != 200 {
			t.Fatalf("GET from a fifth address = %d while 8 uploads trickle", got)
		}
		if s, _ := probeStatus(t, addr, "198.51.100.5", d); s != 200 && s != 409 {
			t.Fatalf("PUT from a fifth address = %d while 8 uploads trickle", s)
		}
	}
	_ = held
}

func TestUploadsPerIP(t *testing.T) {
	d, addr := proxiedServer(t)
	heldUpload(t, addr, "198.51.100.1", d)
	heldUpload(t, addr, "198.51.100.1", d)
	var hdr http.Header
	waitStatus(t, 503, func() int { var s int; s, hdr = probeStatus(t, addr, "198.51.100.1", d); return s })
	if hdr.Get("Retry-After") != "1" {
		t.Fatalf("Retry-After = %q", hdr.Get("Retry-After"))
	}
	// A third upload (a body that is arriving) is refused with Connection: close.
	auth := boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), []byte("x"), false)
	head := fmt.Sprintf("PUT /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: 5000\r\nX-Forwarded-For: 198.51.100.1\r\n\r\nab", auth)
	resp := rawStatus(t, addr, head)
	if resp.StatusCode != 503 || !resp.Close || resp.Header.Get("Retry-After") != "1" {
		t.Fatalf("third upload = %d close=%v retry=%q", resp.StatusCode, resp.Close, resp.Header.Get("Retry-After"))
	}
	// Another address still uploads.
	if s, _ := probeStatus(t, addr, "198.51.100.2", d); s != 200 && s != 409 {
		t.Fatalf("another address = %d", s)
	}
}

func TestUploadsInstanceCap(t *testing.T) {
	// The spec's numbers, literally: 32 on the instance, 2 per address.
	if board.UploadsInstance != 32 || board.UploadsPerIP != 2 {
		t.Fatalf("uploads %d / %d per IP", board.UploadsInstance, board.UploadsPerIP)
	}
	d, addr := proxiedServer(t)
	for i := 1; i <= 16; i++ {
		x := fmt.Sprintf("198.51.100.%d", i)
		heldUpload(t, addr, x, d)
		heldUpload(t, addr, x, d)
	}
	// 32 are held (poll until the server has all of them); the 33rd, from a
	// 17th address, is refused with Retry-After 1.
	var hdr http.Header
	waitStatus(t, 503, func() int { var s int; s, hdr = probeStatus(t, addr, "198.51.100.17", d); return s })
	if hdr.Get("Retry-After") != "1" {
		t.Fatalf("Retry-After = %q", hdr.Get("Retry-After"))
	}
	// Everything else is still served from other addresses: a transfer, a
	// challenge, and a delete.
	if got := getStatus(t, addr, "198.51.100.18", d); got != 200 {
		t.Fatalf("GET with 32 uploads in = %d", got)
	}
	resp, err := http.Get("http://" + addr + "/api/v1/altcha/challenge") //nolint:noctx // loopback test
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("challenge with 32 uploads in = %d", resp.StatusCode)
	}
	del, _ := http.NewRequest("DELETE", "http://"+addr+"/api/v1/board", nil)
	del.Header.Set("Authorization", d.sign("DELETE", nil, false))
	del.Header.Set("X-Forwarded-For", "198.51.100.19")
	dr, err := http.DefaultClient.Do(del)
	if err != nil {
		t.Fatal(err)
	}
	dr.Body.Close()
	if dr.StatusCode != 204 {
		t.Fatalf("DELETE with 32 uploads in = %d", dr.StatusCode)
	}
}

type errReader struct {
	data []byte
	err  error
	pos  int
}

func (e *errReader) Read(p []byte) (int, error) {
	if e.pos >= len(e.data) {
		return 0, e.err
	}
	n := copy(p, e.data[e.pos:])
	e.pos += n
	return n, nil
}

// Every way a PUT can end gives both slots back: the upload slot when the body
// is in or has failed, the transfer slot with the answer.
func TestUploadSlotReleasedOnEveryExit(t *testing.T) {
	svc := newAltcha(t)
	for _, create := range []bool{false, true} {
		base, ver := int64(1), int64(2)
		if create {
			base, ver = 0, 1
		}
		type exit struct {
			name string
			// reader, declared length, the bytes the signature covers
			body func() (io.Reader, int64, []byte)
			want int // 0: success (200 or 201)
			prep func(d *direct)
		}
		ok := func() []byte {
			p := ""
			if create {
				p = proof(t, svc)
			}
			return putBody(t, base, ver, 64, 1, p)
		}
		exits := []exit{
			{"success", func() (io.Reader, int64, []byte) { b := ok(); return bytes.NewReader(b), int64(len(b)), b }, 0, nil},
			{"deadline cut", func() (io.Reader, int64, []byte) {
				b := ok()
				return &errReader{data: b[:10], err: errors.New("i/o timeout")}, -1, b
			}, 400, nil},
			{"client abort", func() (io.Reader, int64, []byte) {
				b := ok()
				return &errReader{data: b[:10], err: io.ErrUnexpectedEOF}, -1, b
			}, 400, nil},
			{"oversize", func() (io.Reader, int64, []byte) {
				b := bytes.Repeat([]byte(" "), board.MaxPutBody+1)
				return bytes.NewReader(b), -1, b
			}, 413, nil},
			{"bad digest", func() (io.Reader, int64, []byte) {
				b := ok()
				return bytes.NewReader(b), int64(len(b)), []byte("other")
			}, 400, nil},
			{"parser panic", func() (io.Reader, int64, []byte) { b := ok(); return bytes.NewReader(b), int64(len(b)), b }, 400, func(d *direct) {
				board.SetParser(d.h, func([]byte) (board.PutRequest, board.Record, error) { panic("boom") })
			}},
		}
		for _, tc := range exits {
			t.Run(fmt.Sprintf("create=%v/%s", create, tc.name), func(t *testing.T) {
				d := newDirect(t, withAltcha(svc))
				if !create {
					d.seed(1, 1)
				}
				if tc.prep != nil {
					tc.prep(d)
				}
				rd, cl, signed := tc.body()
				r := httptest.NewRequest("PUT", "/board", rd)
				r.ContentLength = cl
				r.RemoteAddr = "192.0.2.7:1"
				r.Header.Set("Content-Type", "application/json")
				r.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), signed, create))
				rec := deadlineRecorder{httptest.NewRecorder()}
				d.rt.ServeHTTP(rec, r)
				if tc.want == 0 {
					if rec.Code != 200 && rec.Code != 201 {
						t.Fatalf("status = %d %s", rec.Code, rec.Body)
					}
				} else if rec.Code != tc.want {
					t.Fatalf("status = %d %s, want %d", rec.Code, rec.Body, tc.want)
				}
				if up, tr := board.Held(d.h); up != 0 || tr != 0 {
					t.Fatalf("slots held afterwards: uploads %d, transfers %d", up, tr)
				}
			})
		}
	}
}

// gatedBody delivers its bytes only after release is closed.
type gatedBody struct {
	data    []byte
	started chan struct{}
	release chan struct{}
	pos     int
	once    bool
}

func (g *gatedBody) Read(p []byte) (int, error) {
	if !g.once {
		g.once = true
		close(g.started)
		<-g.release
	}
	if g.pos >= len(g.data) {
		return 0, io.EOF
	}
	n := copy(p, g.data[g.pos:])
	g.pos += n
	return n, nil
}

func TestTransferSlotOnlyAfterBody(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	b := putBody(t, 1, 2, 64, 1, "")
	g := &gatedBody{data: b, started: make(chan struct{}), release: make(chan struct{})}
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		r := httptest.NewRequest("PUT", "/board", g)
		r.ContentLength = int64(len(b))
		r.RemoteAddr = "192.0.2.7:1"
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), b, false))
		rec := deadlineRecorder{httptest.NewRecorder()}
		d.rt.ServeHTTP(rec, r)
		done <- rec.ResponseRecorder
	}()
	select {
	case <-g.started:
	case <-time.After(5 * time.Second):
		t.Fatal("the body was never read")
	}
	if up, tr := board.Held(d.h); up != 1 || tr != 0 {
		t.Fatalf("while the body arrives: uploads %d, transfers %d (want 1, 0)", up, tr)
	}
	close(g.release)
	rec := <-done
	if rec.Code != 200 {
		t.Fatalf("status = %d", rec.Code)
	}
	if up, tr := board.Held(d.h); up != 0 || tr != 0 {
		t.Fatalf("afterwards: uploads %d, transfers %d", up, tr)
	}

	// Once the body is in, the upload slot is gone and the transfer slot is
	// held while the request is worked on (here: blocked reading the store).
	d2 := newDirect(t)
	d2.seed(1, 1)
	d2.st.updateLost = true
	inStore, unblock := make(chan struct{}), make(chan struct{})
	var once sync.Once
	d2.st.readHook = func() { once.Do(func() { close(inStore) }); <-unblock }
	b2 := putBody(t, 1, 2, 64, 1, "")
	done2 := make(chan struct{})
	go func() {
		defer close(done2)
		d2.putAs(kit(), b2, false, nil)
	}()
	select {
	case <-inStore:
	case <-time.After(5 * time.Second):
		t.Fatal("the request never reached the store")
	}
	if up, tr := board.Held(d2.h); up != 0 || tr != 1 {
		t.Fatalf("body in, store busy: uploads %d, transfers %d (want 0, 1)", up, tr)
	}
	close(unblock)
	<-done2
}

// A refused transfer slot after the body has arrived is 503 + Retry-After 1,
// and leaks neither slot, on the update and on the create path.
func TestTransferRefusedAfterBody(t *testing.T) {
	svc := newAltcha(t)
	for _, create := range []bool{false, true} {
		d := newDirect(t, withAltcha(svc))
		if !create {
			d.seed(1, 1)
		}
		var holds []func()
		for range board.TransfersPerIP {
			rel, ok := board.AcquireForTest(d.h, netipAddr("192.0.2.7"))
			if !ok {
				t.Fatal("could not hold a transfer slot")
			}
			holds = append(holds, rel)
		}
		var rec *httptest.ResponseRecorder
		if create {
			rec = d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true)
		} else {
			rec = d.put(putBody(t, 1, 2, 64, 1, ""), false)
		}
		wantErr(t, rec, 503, httperr.CodeUnavailable)
		if rec.Header().Get("Retry-After") != "1" {
			t.Fatalf("create=%v: Retry-After = %q", create, rec.Header().Get("Retry-After"))
		}
		if up, _ := board.Held(d.h); up != 0 {
			t.Fatalf("create=%v: upload slot leaked (%d)", create, up)
		}
		if _, ok := d.st.Row(kit().ID); create && ok {
			t.Fatal("a refused create stored a board")
		}
		for _, r := range holds {
			r()
		}
		if _, tr := board.Held(d.h); tr != 0 {
			t.Fatalf("create=%v: transfer slots left: %d", create, tr)
		}
		// The slots are free again: the same request now goes through.
		if create {
			rec = d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true)
		} else {
			rec = d.put(putBody(t, 1, 2, 64, 1, ""), false)
		}
		if rec.Code != 200 && rec.Code != 201 {
			t.Fatalf("create=%v: after release = %d %s", create, rec.Code, rec.Body)
		}
	}
}

// capRecorder records the write deadline a handler sets and can refuse it.
type capRecorder struct {
	*httptest.ResponseRecorder
	writeDL  time.Time
	writeErr error
}

func (c *capRecorder) SetReadDeadline(time.Time) error { return nil }
func (c *capRecorder) SetWriteDeadline(t time.Time) error {
	c.writeDL = t
	return c.writeErr
}

func TestWriteDeadlineLengthAndError(t *testing.T) {
	if server.WriteTimeout != 30*time.Second {
		t.Fatalf("WriteTimeout = %v", server.WriteTimeout)
	}
	d := newDirect(t)
	d.seed(1, 1)
	b := putBody(t, 1, 2, 64, 1, "")
	mk := func() *http.Request {
		r := httptest.NewRequest("PUT", "/board", bytes.NewReader(b))
		r.RemoteAddr = "192.0.2.7:1"
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), b, false))
		return r
	}
	rec := &capRecorder{ResponseRecorder: httptest.NewRecorder()}
	before := time.Now()
	d.rt.ServeHTTP(rec, mk())
	if rec.Code != 200 {
		t.Fatalf("status = %d", rec.Code)
	}
	if got := rec.writeDL.Sub(before); got < 29*time.Second || got > 31*time.Second {
		t.Fatalf("write deadline is %v ahead, want the 30 s window", got)
	}

	// A deadline the connection refuses is a server fault: 503, not 400.
	d2 := newDirect(t)
	d2.seed(1, 1)
	bad := &capRecorder{ResponseRecorder: httptest.NewRecorder(), writeErr: errors.New("no")}
	r := httptest.NewRequest("PUT", "/board", bytes.NewReader(b))
	r.RemoteAddr = "192.0.2.7:1"
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d2.clk.Now().Unix(), b, false))
	d2.rt.ServeHTTP(bad, r)
	wantErr(t, bad.ResponseRecorder, 503, httperr.CodeUnavailable)
	if bad.Header().Get("Retry-After") != "5" {
		t.Fatalf("Retry-After = %q", bad.Header().Get("Retry-After"))
	}
	if up, tr := board.Held(d2.h); up != 0 || tr != 0 {
		t.Fatalf("slots held: %d %d", up, tr)
	}
}

func TestTrackedKeysCoversEveryLimiter(t *testing.T) {
	d := newDirect(t, withAltcha(newAltcha(t)))
	if n := d.h.TrackedKeys(); n != 0 {
		t.Fatalf("fresh handler tracks %d", n)
	}
	board.ChargeCommitted(d.h, kit().ID, 10)
	if n := d.h.TrackedKeys(); n != 1 {
		t.Fatalf("after a committed charge: %d", n)
	}
	rel, _ := board.AcquireForTest(d.h, netipAddr("192.0.2.1"))
	if n := d.h.TrackedKeys(); n != 2 {
		t.Fatalf("with a transfer slot held: %d", n)
	}
	up, _ := board.AcquireUploadForTest(d.h, netipAddr("192.0.2.1"))
	if n := d.h.TrackedKeys(); n != 3 {
		t.Fatalf("with an upload slot held: %d", n)
	}
	rel()
	up()
	if n := d.h.TrackedKeys(); n != 1 {
		t.Fatalf("after the slots are given back: %d", n)
	}
}

type panicReader struct{}

func (panicReader) Read([]byte) (int, error) { panic("reader bug") }

// Even a panic while the body is read gives the upload slot back: the release
// is a defer, not only a call on the paths that return normally.
func TestUploadSlotReleasedOnPanic(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	r := httptest.NewRequest("PUT", "/board", panicReader{})
	r.ContentLength = -1
	r.RemoteAddr = "192.0.2.7:1"
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", boardtest.AuthHeader(kit(), "PUT", d.clk.Now().Unix(), []byte("x"), false))
	func() {
		defer func() {
			if recover() == nil {
				t.Error("the reader's panic did not reach the test")
			}
		}()
		d.rt.ServeHTTP(deadlineRecorder{httptest.NewRecorder()}, r)
	}()
	if up, tr := board.Held(d.h); up != 0 || tr != 0 {
		t.Fatalf("slots held after a panic: uploads %d, transfers %d", up, tr)
	}
}
