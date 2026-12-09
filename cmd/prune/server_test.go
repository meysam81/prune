package main

import (
	"context"
	"crypto/sha256"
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

	"github.com/goccy/go-json"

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
