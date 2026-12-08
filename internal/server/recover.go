package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"runtime/debug"
	"time"

	"github.com/meysam81/prune/internal/httperr"
	"github.com/meysam81/prune/internal/logger"
)

// statusWriter records whether the response has started, so the recoverer
// knows if a JSON 500 can still be sent. Unwrap lets
// http.NewResponseController reach the connection.
//
// chimux's metrics writer sits between the two recoverers and does not
// unwrap, so the writer also answers the connection controls itself, through
// conn: the writer the outermost recoverer saw, which is the real one.
type statusWriter struct {
	http.ResponseWriter
	conn  http.ResponseWriter
	wrote bool
}

// connKey holds the writer of the outermost recoverer in the request context.
type connKey struct{}

func (w *statusWriter) WriteHeader(code int) {
	w.wrote = true
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(p []byte) (int, error) {
	w.wrote = true
	return w.ResponseWriter.Write(p)
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// SetReadDeadline and SetWriteDeadline serve http.ResponseController.
func (w *statusWriter) SetReadDeadline(t time.Time) error {
	return http.NewResponseController(w.conn).SetReadDeadline(t)
}

func (w *statusWriter) SetWriteDeadline(t time.Time) error {
	return http.NewResponseController(w.conn).SetWriteDeadline(t)
}

// FlushError serves http.ResponseController.Flush.
func (w *statusWriter) FlushError() error {
	w.wrote = true
	return http.NewResponseController(w.conn).Flush()
}

// Flush serves handlers that assert http.Flusher. A flush that fails means the
// connection is gone: abort it, as a failed write does.
func (w *statusWriter) Flush() {
	if err := w.FlushError(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		panic(http.ErrAbortHandler)
	}
}

// recoverer turns a handler panic into the JSON 500. It logs the panic's type
// and stack, never its value, which may hold a secret. http.ErrAbortHandler is
// re-panicked for net/http; a panic after the response started aborts the
// connection the same way, as the client cannot be answered any more.
func recoverer(l *logger.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn := w
			if outer, ok := r.Context().Value(connKey{}).(http.ResponseWriter); ok {
				conn = outer
			}
			sw := &statusWriter{ResponseWriter: w, conn: conn}
			if conn == w {
				r = r.WithContext(context.WithValue(r.Context(), connKey{}, sw))
			}
			defer func() {
				v := recover()
				if v == nil {
					return
				}
				if v == http.ErrAbortHandler { //nolint:errorlint // the sentinel is the panic value itself
					panic(v)
				}
				if werr, ok := httperr.IsWriteFailure(v); ok {
					l.Warn().Str("error_type", fmt.Sprintf("%T", werr)).Msg("response write failed")
					return
				}
				l.Error().Str("type", fmt.Sprintf("%T", v)).Bytes("stack", debug.Stack()).Msg("panic")
				if sw.wrote {
					panic(http.ErrAbortHandler)
				}
				httperr.Unavailable(sw)
			}()
			next.ServeHTTP(sw, r)
		})
	}
}
