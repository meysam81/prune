package server

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/meysam81/prune/internal/logger"
)

// ShutdownTimeout is how long Serve lets in-flight requests finish after its
// context ends, before it closes the remaining connections. The service
// manager's stop timeout must be longer.
const ShutdownTimeout = 10 * time.Second

// WriteTimeout is how long a response has to be written. net/http starts the
// clock when the request headers are in, so a handler that reads a slow body
// restarts it (http.ResponseController.SetWriteDeadline) once the body is read.
const WriteTimeout = 30 * time.Second

// NewHTTPServer returns the hardened server: bounded header, read, write and
// idle times, and a 16 KiB header cap. The caller sets the rest.
func NewHTTPServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      WriteTimeout,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
}

// Serve serves h on ln until ctx ends, then stops accepting and gives
// in-flight requests ShutdownTimeout to finish before it closes what is left.
// It returns nil after a shutdown, soft or forced; any other serve error is
// returned.
func Serve(ctx context.Context, ln net.Listener, h http.Handler, l *logger.Logger) error {
	srv := NewHTTPServer(h)
	srv.ErrorLog = stdLogger(l)
	// Request contexts live through the soft budget so a handler that honours
	// its context can finish; they end only when the budget is spent.
	baseCtx, cancelBase := context.WithCancel(context.Background())
	defer cancelBase()
	srv.BaseContext = func(net.Listener) context.Context { return baseCtx }

	serveErr := make(chan error, 1)
	var wg sync.WaitGroup
	wg.Go(func() {
		err := srv.Serve(ln)
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		serveErr <- err
	})

	select {
	case err := <-serveErr:
		// The listener failed before any shutdown was asked for.
		wg.Wait()
		return err
	case <-ctx.Done():
	}

	l.Info().Msg("shutting down")

	soft, cancelSoft := context.WithTimeout(context.Background(), ShutdownTimeout)
	defer cancelSoft()
	if err := srv.Shutdown(soft); err != nil {
		l.Warn().Err(err).Msg("graceful shutdown timed out, closing connections")
		cancelBase()
		if err := srv.Close(); err != nil {
			l.Warn().Err(err).Msg("close after shutdown timeout")
		}
	}
	wg.Wait()
	err := <-serveErr
	l.Info().Msg("stopped")
	return err
}

// stdLogger routes the standard library's server errors (bad requests, TLS
// and connection faults) into the injected logger at warn level, so they do
// not reach stderr unstructured. Their lines carry the peer address, which is
// loopback behind the proxy. No access log exists: headers stay out of logs.
func stdLogger(l *logger.Logger) *log.Logger {
	return log.New(warnWriter{l}, "", 0)
}

type warnWriter struct{ l *logger.Logger }

func (w warnWriter) Write(p []byte) (int, error) {
	w.l.Warn().Msg(strings.TrimSpace(string(p)))
	return len(p), nil
}
