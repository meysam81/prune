package server

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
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
	var wg sync.WaitGroup
	defer wg.Wait()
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
	wg.Go(func() { done <- Serve(ctx, ln, h, logger.NopPtr()) })

	status := make(chan int, 1)
	wg.Go(func() {
		resp, err := http.Get("http://" + addr + "/")
		if err != nil {
			t.Error(err)
			status <- 0
			return
		}
		closeOrFail(t, resp.Body)
		status <- resp.StatusCode
	})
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
		closeOrFail(t, c)
		t.Fatal("listener still accepts after Serve returned")
	}
}

// pipeListener is an in-memory listener: Accept receives one end of each
// net.Pipe pair. Channel and pipe waits block durably, so testing/synctest
// can advance its fake clock (a real loopback socket cannot).
type pipeListener struct {
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func newPipeListener() *pipeListener {
	return &pipeListener{conns: make(chan net.Conn), closed: make(chan struct{})}
}

func (l *pipeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *pipeListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (*pipeListener) Addr() net.Addr { return pipeAddr{} }

// dial returns the client end of a new connection.
func (l *pipeListener) dial() net.Conn {
	client, server := net.Pipe()
	l.conns <- server
	return client
}

type pipeAddr struct{}

func (pipeAddr) Network() string { return "pipe" }
func (pipeAddr) String() string  { return "pipe" }

// A handler that never returns is cut off when the budget is spent: Serve
// returns nil after exactly ShutdownTimeout on the fake clock, and the
// handler's request context ends only then.
func TestServeBoundedShutdown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var wg sync.WaitGroup
		defer wg.Wait()
		ln := newPipeListener()
		started := make(chan struct{})
		ctxEnded := make(chan struct{})
		stuck := make(chan struct{})
		h := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			close(started)
			<-r.Context().Done()
			close(ctxEnded)
			<-stuck // never returns on its own
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		wg.Go(func() { done <- Serve(ctx, ln, h, logger.NopPtr()) })

		client := ln.dial()
		wg.Go(func() {
			if _, err := client.Write([]byte("GET / HTTP/1.1\r\nHost: x\r\n\r\n")); err != nil {
				t.Error(err)
			}
		})
		<-started
		start := time.Now()
		cancel()

		time.Sleep(ShutdownTimeout - time.Second)
		select {
		case <-ctxEnded:
			t.Fatal("request context ended before the budget was spent")
		case err := <-done:
			t.Fatalf("Serve returned %v before the budget was spent", err)
		default:
		}
		if err := <-done; err != nil {
			t.Fatalf("Serve = %v, want nil", err)
		}
		if el := time.Since(start); el < ShutdownTimeout || el > ShutdownTimeout+2*time.Second {
			t.Fatalf("Serve returned after %v, want about %v", el, ShutdownTimeout)
		}
		<-ctxEnded
		close(stuck)
		closeOrFail(t, client)
	})
}

func TestServeReturnsListenerError(t *testing.T) {
	ln := listen(t)
	closeOrFail(t, ln)
	if err := Serve(context.Background(), ln, http.NotFoundHandler(), logger.NopPtr()); err == nil {
		t.Fatal("Serve on a closed listener returned nil")
	}
}

// The server Serve builds sends the standard library's server errors (here a
// handler panic) to the injected logger at warn level, not to stderr.
func TestServeErrorLogUsesInjectedLogger(t *testing.T) {
	var wg sync.WaitGroup
	defer wg.Wait()
	var mu sync.Mutex
	var buf bytes.Buffer
	log := zerolog.New(lockedWriter{&mu, &buf})

	ln := newPipeListener()
	h := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("marker-42") })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	wg.Go(func() { done <- Serve(ctx, ln, h, &log) })

	client := ln.dial()
	wg.Go(func() {
		if _, err := client.Write([]byte("GET / HTTP/1.1\r\nHost: x\r\n\r\n")); err != nil {
			t.Error(err)
		}
	})
	if _, err := io.Copy(io.Discard, client); err != nil { // the server closes the connection after the panic
		t.Error(err)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Serve = %v, want nil", err)
	}

	mu.Lock()
	defer mu.Unlock()
	out := buf.String()
	if !strings.Contains(out, `"level":"warn"`) || !strings.Contains(out, "marker-42") {
		t.Fatalf("log = %q, want a warn line carrying the panic", out)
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

func TestServeLogsShutdown(t *testing.T) {
	var wg sync.WaitGroup
	defer wg.Wait()
	var buf syncBuf
	log := zerolog.New(&buf)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	wg.Go(func() { done <- Serve(ctx, listen(t), http.NotFoundHandler(), &log) })
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	i, j := strings.Index(out, "shutting down"), strings.Index(out, "stopped")
	if i < 0 || j < i {
		t.Fatalf("log = %q, want shutting down then stopped", out)
	}
}

func closeOrFail(t *testing.T, c io.Closer) {
	t.Helper()
	if err := c.Close(); err != nil {
		t.Errorf("close: %v", err)
	}
}

// probeListener wraps each accepted connection so the test sees, at the
// instant the server closes it, whether the request context was already
// cancelled.
type probeListener struct {
	*pipeListener
	onClose func()
}

func (l probeListener) Accept() (net.Conn, error) {
	c, err := l.pipeListener.Accept()
	if err != nil {
		return nil, err
	}
	return probeConn{Conn: c, onClose: l.onClose}, nil
}

type probeConn struct {
	net.Conn
	onClose func()
}

func (c probeConn) Close() error {
	c.onClose()
	return c.Conn.Close()
}

// When the soft budget is spent the request contexts are cancelled before the
// remaining connections are closed, so a handler that honours its context
// sees the cancellation itself and not merely a dead connection.
func TestServeCancelsRequestsBeforeClosingConnections(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var wg sync.WaitGroup
		defer wg.Wait()
		var reqCtx atomic.Pointer[context.Context]
		var cancelledAtClose atomic.Bool
		ln := probeListener{newPipeListener(), func() {
			if c := reqCtx.Load(); c != nil && (*c).Err() != nil {
				cancelledAtClose.Store(true)
			}
		}}
		started, stuck := make(chan struct{}), make(chan struct{})
		h := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			ctx := r.Context()
			reqCtx.Store(&ctx)
			close(started)
			<-stuck
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		wg.Go(func() { done <- Serve(ctx, ln, h, logger.NopPtr()) })

		client := ln.pipeListener.dial()
		wg.Go(func() { _, _ = client.Write([]byte("GET / HTTP/1.1\r\nHost: x\r\n\r\n")) })
		<-started
		cancel()
		err := <-done
		close(stuck)
		closeOrFail(t, client)
		if err != nil {
			t.Errorf("Serve = %v, want nil", err)
		}
		if !cancelledAtClose.Load() {
			t.Error("the connection was closed before the request context was cancelled")
		}
	})
}
