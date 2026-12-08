package server

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/meysam81/prune/internal/logger"
)

func TestHTTPServerHardening(t *testing.T) {
	srv := NewHTTPServer(http.NotFoundHandler())
	for name, c := range map[string][2]time.Duration{
		"ReadHeaderTimeout": {srv.ReadHeaderTimeout, 5 * time.Second},
		"ReadTimeout":       {srv.ReadTimeout, 60 * time.Second},
		"WriteTimeout":      {srv.WriteTimeout, 30 * time.Second},
		"IdleTimeout":       {srv.IdleTimeout, 120 * time.Second},
	} {
		if c[0] != c[1] {
			t.Errorf("%s = %v, want %v", name, c[0], c[1])
		}
	}
	if srv.MaxHeaderBytes != 16<<10 {
		t.Errorf("MaxHeaderBytes = %d, want %d", srv.MaxHeaderBytes, 16<<10)
	}
	if ShutdownTimeout != 10*time.Second {
		t.Errorf("ShutdownTimeout = %v, want 10s", ShutdownTimeout)
	}
}

func listen(t *testing.T) net.Listener {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return ln
}

func TestServeGracefulShutdown(t *testing.T) {
	ln := listen(t)
	addr := ln.Addr().String()
	started, release := make(chan struct{}), make(chan struct{})
	h := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-release
		w.WriteHeader(http.StatusOK)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, ln, h, logger.NopPtr()) }()

	status := make(chan int, 1)
	go func() {
		resp, err := http.Get("http://" + addr + "/")
		if err != nil {
			t.Error(err)
			status <- 0
			return
		}
		_ = resp.Body.Close()
		status <- resp.StatusCode
	}()
	<-started
	cancel()

	select {
	case err := <-done:
		t.Fatalf("Serve returned %v while a request was in flight", err)
	case <-time.After(200 * time.Millisecond):
	}
	close(release)
	if got := <-status; got != http.StatusOK {
		t.Fatalf("in-flight request status = %d, want 200", got)
	}
	if err := <-done; err != nil {
		t.Fatalf("Serve = %v, want nil", err)
	}
	if c, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
		_ = c.Close()
		t.Fatal("listener still accepts after Serve returned")
	}
}

// A handler that never returns is cut off when the budget is spent: Serve
// returns nil, and the request context of that handler has ended only then.
// The budget is lowered and the clock is real: testing/synctest cannot drive
// a real loopback socket (network waits are not durably blocking, the fake
// clock never advances and the test hangs).
func TestServeBoundedShutdown(t *testing.T) {
	const budget = 300 * time.Millisecond
	old := shutdownTimeout
	shutdownTimeout = budget
	t.Cleanup(func() { shutdownTimeout = old })

	ln := listen(t)
	started := make(chan struct{})
	ctxEnded := make(chan struct{})
	stuck := make(chan struct{})
	t.Cleanup(func() { close(stuck) })
	h := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(ctxEnded)
		<-stuck // never returns on its own
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, ln, h, logger.NopPtr()) }()

	go func() {
		if resp, err := http.Get("http://" + ln.Addr().String() + "/"); err == nil {
			_ = resp.Body.Close()
		}
	}()
	<-started
	start := time.Now()
	cancel()

	select {
	case <-ctxEnded:
		t.Fatal("request context ended before the budget was spent")
	case <-time.After(budget / 2):
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Serve = %v, want nil", err)
		}
	case <-time.After(budget + 2*time.Second):
		t.Fatal("Serve did not return within the budget plus 2s")
	}
	if el := time.Since(start); el < budget {
		t.Fatalf("Serve returned after %v, before the %v budget", el, budget)
	}
	<-ctxEnded
}

func TestServeReturnsListenerError(t *testing.T) {
	ln := listen(t)
	_ = ln.Close()
	if err := Serve(context.Background(), ln, http.NotFoundHandler(), logger.NopPtr()); err == nil {
		t.Fatal("Serve on a closed listener returned nil")
	}
}

// The standard library's server errors reach the injected logger at warn
// level, not stderr.
func TestServerErrorLogUsesInjectedLogger(t *testing.T) {
	var mu sync.Mutex
	var buf bytes.Buffer
	l := zerolog.New(lockedWriter{&mu, &buf})
	var log logger.Logger = l

	std := stdLogger(&log)
	std.Printf("http: Accept error: marker-%d", 42)

	mu.Lock()
	defer mu.Unlock()
	out := buf.String()
	if !strings.Contains(out, `"level":"warn"`) || !strings.Contains(out, "marker-42") {
		t.Fatalf("log line = %q, want a warn line with the message", out)
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	b  *bytes.Buffer
}

func (w lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}
