package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/goccy/go-json"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
)

// TestMemoryUnderLoad runs the real binary under GOMEMLIMIT=200MiB with the
// spec's worst case at once: 32 maximum-size uploads still arriving and 8
// maximum-size transfers, and reports its peak resident set. It runs only when
// PRUNE_MEMTEST_BIN names a built binary:
//
//	go build -o /tmp/prune ./cmd/prune && PRUNE_MEMTEST_BIN=/tmp/prune go test ./cmd/prune -run MemoryUnderLoad -v
func TestMemoryUnderLoad(t *testing.T) {
	bin := os.Getenv("PRUNE_MEMTEST_BIN")
	if bin == "" {
		t.Skip("PRUNE_MEMTEST_BIN is not set")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	listen := ln.Addr().String()
	_ = ln.Close()
	dir := t.TempDir()
	cmd := exec.Command(bin, "server")
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"),
		"PRUNE_LISTEN=" + listen, "PRUNE_DB_PATH=" + filepath.Join(dir, "prune.db"),
		"PRUNE_TRUSTED_PROXIES=127.0.0.0/8", "PRUNE_ALTCHA_COST=1000",
		"PRUNE_LOG_LEVEL=critical", "GOMEMLIMIT=200MiB",
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	base := "http://" + listen
	for i := 0; ; i++ {
		if resp, err := http.Get(base + "/readyz"); err == nil { //nolint:noctx // loopback test
			_ = resp.Body.Close()
			break
		}
		if i > 100 {
			t.Fatal("the server did not start")
		}
		time.Sleep(50 * time.Millisecond)
	}

	createBoard(t, base)
	secret := make([]byte, 16)
	for i := range secret {
		secret[i] = byte(i)
	}
	k := boardtest.DeriveKeys(secret)
	maxBody := func(ver int64) []byte {
		b, err := json.Marshal(board.PutRequest{BaseVer: ver - 1, Envelope: &board.Envelope{V: 1, Ver: ver,
			N: b64url(make([]byte, 12)), Ct: b64url(bytes.Repeat([]byte{7}, board.MaxCt))}})
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	big := maxBody(2)
	put := func(body []byte, xff string) int {
		req, _ := http.NewRequest("PUT", base+"/api/v1/board", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-For", xff)
		req.Header.Set("Authorization", boardtest.AuthHeader(k, "PUT", time.Now().Unix(), body, false))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	if got := put(big, "203.0.113.200"); got != 200 {
		t.Fatalf("storing the maximum board = %d", got)
	}

	// 32 uploads, each stopped 100 bytes short of complete.
	body := maxBody(3)
	var conns []net.Conn
	for i := range 32 {
		c, err := net.Dial("tcp", listen)
		if err != nil {
			t.Fatal(err)
		}
		conns = append(conns, c)
		head := fmt.Sprintf("PUT /api/v1/board HTTP/1.1\r\nHost: x\r\nAuthorization: %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\nX-Forwarded-For: 198.51.100.%d\r\n\r\n",
			boardtest.AuthHeader(k, "PUT", time.Now().Unix(), body, false), len(body), i/2+1)
		if _, err := io.WriteString(c, head); err != nil {
			t.Fatal(err)
		}
		if _, err := c.Write(body[:len(body)-100]); err != nil {
			t.Fatal(err)
		}
	}
	time.Sleep(500 * time.Millisecond)

	// 8 maximum-size transfers at once, a few rounds, while the uploads wait.
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			for range 5 {
				req, _ := http.NewRequest("GET", base+"/api/v1/board", nil)
				req.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d", i/2+1))
				req.Header.Set("Authorization", boardtest.AuthHeader(k, "GET", time.Now().Unix(), nil, false))
				resp, err := http.DefaultClient.Do(req)
				if err != nil {
					t.Error(err)
					return
				}
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
		})
	}
	wg.Wait()

	// Finish the uploads; they answer 200 or 409 (one wins the swap), or 503
	// when 8 transfers are already running.
	for _, c := range conns {
		if _, err := c.Write(body[len(body)-100:]); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range conns {
		_ = c.SetReadDeadline(time.Now().Add(20 * time.Second))
		resp, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != 200 && resp.StatusCode != 409 && resp.StatusCode != 503 {
			t.Errorf("upload answered %d", resp.StatusCode)
		}
		_ = resp.Body.Close()
		_ = c.Close()
	}

	status, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", cmd.Process.Pid))
	if err != nil {
		t.Fatal(err)
	}
	var hwmKB int
	for _, l := range strings.Split(string(status), "\n") {
		if v, ok := strings.CutPrefix(l, "VmHWM:"); ok {
			hwmKB, _ = strconv.Atoi(strings.Fields(v)[0])
		}
	}
	t.Logf("peak RSS (VmHWM) = %d MiB under GOMEMLIMIT=200MiB", hwmKB/1024)
	if hwmKB == 0 || hwmKB > 200*1024 {
		t.Fatalf("peak RSS %d MiB", hwmKB/1024)
	}
}

func b64url(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
