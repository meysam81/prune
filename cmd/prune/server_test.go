package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	lib "github.com/altcha-org/altcha-lib-go/v2"
	"github.com/goccy/go-json"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/server"
)

func captureStderr(t *testing.T) func() string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	orig := os.Stderr
	os.Stderr = w
	t.Cleanup(func() { os.Stderr = orig })
	return func() string {
		os.Stderr = orig
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
}

func TestServerRefusesBadConfig(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", ":8080")
	t.Setenv("PRUNE_LOG_LEVEL", "loud")
	read := captureStderr(t)
	err := runServer(t.Context(), "1.2.3", nil)
	out := read()
	if !errors.Is(err, errReported) {
		t.Fatalf("err = %v, want errReported", err)
	}
	for _, want := range []string{"PRUNE_LISTEN", "PRUNE_LOG_LEVEL"} {
		if !strings.Contains(out, want) {
			t.Errorf("stderr lacks %q:\n%s", want, out)
		}
	}
}

func get(t *testing.T, url string) []byte {
	t.Helper()
	resp, err := http.Get(url) //nolint:noctx // test against a loopback listener
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			t.Error(err)
		}
	}()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: %d %s", url, resp.StatusCode, b)
	}
	return b
}

func TestServerServes(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "127.0.0.1:8080")
	t.Setenv("PRUNE_LOG_LEVEL", "critical")
	t.Setenv("PRUNE_DB_PATH", filepath.Join(t.TempDir(), "prune.db"))
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	var wg sync.WaitGroup
	defer wg.Wait()
	wg.Go(func() { done <- runServer(ctx, "1.2.3", ln) })
	base := "http://" + ln.Addr().String()

	var v server.VersionResponse
	if err := json.Unmarshal(get(t, base+"/api/v1/version"), &v); err != nil {
		t.Fatal(err)
	}
	if v.Version != "1.2.3" {
		t.Fatalf("version = %q", v.Version)
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	var ready server.ReadyResponse
	if err := json.Unmarshal(get(t, base+"/readyz"), &ready); err != nil {
		t.Fatal(err)
	}
	if ready.Digest != hex.EncodeToString(sum[:]) {
		t.Fatalf("digest = %q", ready.Digest)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("runServer after cancel: %v", err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("runServer did not return after cancel")
	}
}

func TestServerRefusesWithoutDigest(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "127.0.0.1:8080")
	t.Setenv("PRUNE_LOG_LEVEL", "critical")
	t.Setenv("PRUNE_DB_PATH", filepath.Join(t.TempDir(), "prune.db"))
	for name, fn := range map[string]func() (string, error){
		"error": func() (string, error) { return "", errors.New("boom") },
		"empty": func() (string, error) { return "", nil },
	} {
		t.Run(name, func(t *testing.T) {
			orig := digestFn
			digestFn = fn
			t.Cleanup(func() { digestFn = orig })
			// A regression that serves anyway must fail here, not hang: an
			// ephemeral port and a bounded context end it.
			ln, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := ln.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
					t.Error(err)
				}
			})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			err = runServer(ctx, "1.2.3", ln)
			if err == nil || !strings.Contains(err.Error(), "executable digest") {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

// A failed listen never echoes the PRUNE_LISTEN value, whether the OS error
// embeds the address or the resolver embeds the host name.
func TestListenErrorsNeverEchoTheValue(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := busy.Close(); err != nil {
			t.Error(err)
		}
	}()
	for _, listen := range []string{busy.Addr().String(), "s3cr3t-host-xyz.invalid:8080"} {
		t.Setenv("PRUNE_LISTEN", listen)
		t.Setenv("PRUNE_LOG_LEVEL", "critical")
		t.Setenv("PRUNE_DB_PATH", filepath.Join(t.TempDir(), "prune.db"))
		err := runServer(t.Context(), "1.2.3", nil)
		if err == nil || !strings.Contains(err.Error(), "PRUNE_LISTEN") {
			t.Fatalf("%s: err = %v", listen, err)
		}
		for _, leak := range []string{"127.0.0.1", "s3cr3t", ".invalid", "8080"} {
			if strings.Contains(err.Error(), leak) {
				t.Fatalf("error %q echoes %q", err, leak)
			}
		}
	}
}

// boot starts runServer on a loopback listener with a fresh database and
// returns its base URL and a stop function that cancels and waits for it.
func boot(t *testing.T, env map[string]string) (base, dbPath string, stop func() error) {
	t.Helper()
	dbPath = filepath.Join(t.TempDir(), "prune.db")
	t.Setenv("PRUNE_LISTEN", "127.0.0.1:8080")
	t.Setenv("PRUNE_LOG_LEVEL", "critical")
	t.Setenv("PRUNE_DB_PATH", dbPath)
	t.Setenv("PRUNE_ALTCHA_COST", "1000")
	// Set within one test, an earlier boot's value would carry over.
	t.Setenv("PRUNE_WEB_ORIGIN", "")
	t.Setenv("PRUNE_TRUSTED_PROXIES", "")
	for k, v := range env {
		t.Setenv(k, v)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- runServer(ctx, "1.2.3", ln) }()
	var once sync.Once
	var result error
	stop = func() error {
		once.Do(func() {
			cancel()
			select {
			case result = <-done:
			case <-time.After(15 * time.Second):
				result = errors.New("runServer did not return after cancel")
			}
		})
		return result
	}
	t.Cleanup(func() { _ = stop() })
	return "http://" + ln.Addr().String(), dbPath, stop
}

func TestServerRefusesWithoutDBPath(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "127.0.0.1:8080")
	t.Setenv("PRUNE_LOG_LEVEL", "info")
	t.Setenv("PRUNE_DB_PATH", "")
	read := captureStderr(t)
	err := runServer(t.Context(), "1.2.3", nil)
	out := read()
	if !errors.Is(err, errReported) {
		t.Fatalf("err = %v", err)
	}
	if !strings.Contains(out, "PRUNE_DB_PATH") {
		t.Fatalf("stderr does not name PRUNE_DB_PATH:\n%s", out)
	}
	for _, other := range []string{"PRUNE_LISTEN", "PRUNE_ALTCHA_COST", "PRUNE_MAX_BOARDS", "PRUNE_WEB_ORIGIN"} {
		if strings.Contains(out, other) {
			t.Fatalf("stderr names %s too:\n%s", other, out)
		}
	}
}

func TestServerRefusesBadAltchaCost(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "127.0.0.1:8080")
	t.Setenv("PRUNE_LOG_LEVEL", "info")
	t.Setenv("PRUNE_DB_PATH", filepath.Join(t.TempDir(), "prune.db"))
	t.Setenv("PRUNE_ALTCHA_COST", "60000")
	read := captureStderr(t)
	err := runServer(t.Context(), "1.2.3", nil)
	out := read()
	if !errors.Is(err, errReported) || !strings.Contains(out, "PRUNE_ALTCHA_COST") || strings.Contains(out, "60000") {
		t.Fatalf("err = %v, stderr:\n%s", err, out)
	}
}

func TestServerRefusesUnusableDatabase(t *testing.T) {
	dir := "nodir-" + "s3cr3t-dir"
	path := filepath.Join(t.TempDir(), dir, "prune.db")
	t.Setenv("PRUNE_LISTEN", "127.0.0.1:8080")
	t.Setenv("PRUNE_LOG_LEVEL", "info")
	t.Setenv("PRUNE_DB_PATH", path)
	read := captureStderr(t)
	err := runServer(t.Context(), "1.2.3", nil)
	out := read()
	if err == nil {
		t.Fatal("started with an unusable database")
	}
	// The returned error is what main prints when it is not errReported: it
	// never carries the path or the cause.
	if !errors.Is(err, errReported) {
		t.Fatalf("err = %v, want errReported (the failure is logged once, with its cause)", err)
	}
	// One record, in the server's own log: the step and the cause (the path is
	// fine there).
	var records []string
	for _, line := range strings.Split(out, "\n") {
		if strings.Contains(line, "cannot open the database") {
			records = append(records, line)
		}
	}
	if len(records) != 1 {
		t.Fatalf("%d records of the failure, want 1:\n%s", len(records), out)
	}
	if !strings.Contains(records[0], "open") || !strings.Contains(records[0], "no such file or directory") {
		t.Fatalf("the record lacks the step or the cause: %s", records[0])
	}
}

func TestServerServesBoardAPI(t *testing.T) {
	base, _, _ := boot(t, nil)
	var ch struct {
		Parameters struct {
			Algorithm string `json:"algorithm"`
		} `json:"parameters"`
	}
	if err := json.Unmarshal(get(t, base+"/api/v1/altcha/challenge"), &ch); err != nil || ch.Parameters.Algorithm == "" {
		t.Fatalf("challenge: %v %+v", err, ch)
	}
	resp, err := http.Get(base + "/api/v1/board") //nolint:noctx // loopback test
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close() //nolint:errcheck // test
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("GET /board without a header = %d", resp.StatusCode)
	}
}

// createBoard creates the board of kit secret 00..0f over HTTP, solving the
// server's challenge.
func createBoard(t *testing.T, base string) {
	t.Helper()
	var ch lib.Challenge
	if err := json.Unmarshal(get(t, base+"/api/v1/altcha/challenge"), &ch); err != nil {
		t.Fatal(err)
	}
	sol, err := lib.SolveChallenge(lib.SolveChallengeOptions{Challenge: ch, DeriveKey: lib.DeriveKeyPBKDF2(), Timeout: time.Minute})
	if err != nil || sol == nil {
		t.Fatalf("solve: %v", err)
	}
	raw, err := json.Marshal(lib.Payload{Challenge: ch, Solution: *sol})
	if err != nil {
		t.Fatal(err)
	}
	e := base64.RawURLEncoding
	body, err := json.Marshal(board.PutRequest{Envelope: &board.Envelope{V: 1, Ver: 1,
		N: e.EncodeToString(make([]byte, 12)), Ct: e.EncodeToString(make([]byte, 32))},
		Altcha: base64.StdEncoding.EncodeToString(raw)})
	if err != nil {
		t.Fatal(err)
	}
	secret := make([]byte, 16)
	for i := range secret {
		secret[i] = byte(i)
	}
	k := boardtest.DeriveKeys(secret)
	req, err := http.NewRequest(http.MethodPut, base+"/api/v1/board", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", boardtest.AuthHeader(k, "PUT", time.Now().Unix(), body, true))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close() //nolint:errcheck // test
	if resp.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("create = %d %s", resp.StatusCode, b)
	}
}

func TestMetricsExposesBoards(t *testing.T) {
	base, _, _ := boot(t, nil)
	if out := string(get(t, base+"/metrics")); !strings.Contains(out, "\nprune_boards 0\n") {
		t.Fatalf("before a create:\n%s", out)
	}
	createBoard(t, base)
	if out := string(get(t, base+"/metrics")); !strings.Contains(out, "\nprune_boards 1\n") {
		t.Fatalf("after a create:\n%s", out)
	}
}

func TestServerStopsCleanlyOnCancel(t *testing.T) {
	base, dbPath, stop := boot(t, nil)
	createBoard(t, base)
	if err := stop(); err != nil {
		t.Fatalf("runServer after cancel: %v", err)
	}
	// The pool is closed after the goroutines: the WAL is folded into the
	// database (empty or gone) and the data is there.
	if fi, err := os.Stat(dbPath + "-wal"); err == nil && fi.Size() != 0 {
		t.Fatalf("-wal holds %d bytes after a clean stop", fi.Size())
	}
	if fi, err := os.Stat(dbPath); err != nil || fi.Size() == 0 {
		t.Fatalf("database: %v", err)
	}
}
