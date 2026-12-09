package server

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/meysam81/prune/internal/logger"
)

// stalled sends a request whose chunked body never arrives and returns the
// response, which must not wait for it.
func stalled(t *testing.T, addr, method, path string) *http.Response {
	t.Helper()
	c, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	req := method + " " + path + " HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n1000\r\n"
	if _, err := io.WriteString(c, req); err != nil {
		t.Fatal(err)
	}
	_ = c.SetReadDeadline(time.Now().Add(time.Second))
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatalf("%s %s: no answer within 1 s while the body stalls: %v", method, path, err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func TestStalledBodyDoesNotHoldTheAnswer(t *testing.T) {
	srv := httptest.NewServer(NewHandler(Deps{Log: logger.NopPtr(), Version: "1", Digest: "d"}))
	t.Cleanup(srv.Close)
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"GET", "/api/v1/version", 200},
		{"GET", "/api/v1/nope", 404},
		{"POST", "/api/v1/version", 405},
		{"GET", "/readyz", 200},
	} {
		resp := stalled(t, srv.Listener.Addr().String(), tc.method, tc.path)
		if resp.StatusCode != tc.status {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, resp.StatusCode, tc.status)
		}
		if !resp.Close {
			t.Errorf("%s %s: connection not closed although a body is unread", tc.method, tc.path)
		}
	}
}

func TestBodylessRequestKeepsItsConnection(t *testing.T) {
	srv := httptest.NewServer(NewHandler(Deps{Log: logger.NopPtr(), Version: "1", Digest: "d"}))
	t.Cleanup(srv.Close)
	resp, err := http.Get(srv.URL + "/api/v1/version") //nolint:noctx // loopback test
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.Close || resp.Header.Get("Connection") == "close" {
		t.Fatal("a request without a body got Connection: close")
	}
}
