package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"sync"
	"syscall"
	"time"

	"github.com/meysam81/x/altcha"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/buildinfo"
	"github.com/meysam81/prune/internal/config"
	"github.com/meysam81/prune/internal/cors"
	"github.com/meysam81/prune/internal/logger"
	"github.com/meysam81/prune/internal/server"
	"github.com/meysam81/prune/internal/storage"
	"github.com/meysam81/prune/internal/web"
)

// Test seams: the executable's digest, the clock, how often the limiter
// sweeper and the housekeeper run, and the board handler's constructor.
var (
	digestFn   = buildinfo.ExecutableDigest
	nowFn      = time.Now
	sweepEvery = time.Minute
	reapEvery  = time.Hour
	newBoard   = board.New
)

// runServer serves until ctx ends. A nil ln means listen on the configured
// address. Configuration problems are logged once each and returned as
// errReported.
func runServer(ctx context.Context, version string, ln net.Listener) error {
	cfg, err := config.Load()
	if err != nil {
		l := stderrLogger()
		if joined, ok := err.(interface{ Unwrap() []error }); ok { //nolint:errorlint // errors.Join's list
			for _, e := range joined.Unwrap() {
				l.Error().Msg(e.Error())
			}
		} else {
			l.Error().Msg(err.Error())
		}
		return errReported
	}
	if problems := cfg.Validate(); len(problems) > 0 {
		l := stderrLogger()
		for _, p := range problems {
			l.Error().Msg(p)
		}
		return errReported
	}
	log := logger.New(cfg.LogLevel, !logger.UseColor(os.Stderr, cfg.NoColor))

	// An empty digest would make the updater roll back forever: never serve
	// without one.
	digest, err := digestFn()
	if err != nil {
		return fmt.Errorf("compute executable digest: %w", err)
	}
	if digest == "" {
		return errors.New("compute executable digest: empty")
	}

	st, err := storage.Open(ctx, cfg.DBPath)
	switch {
	case errors.Is(err, storage.ErrSchemaAhead):
		log.Warn().Msg("the database schema is newer than this build: serving it as is")
	case err != nil:
		var oe *storage.OpenError
		if errors.As(err, &oe) {
			// The one record of the failure: the step that failed and the
			// cause (it can name the path; this log is the operator's own).
			// errReported keeps main from printing the fixed text again.
			log.Error().Err(oe.Cause).Str("step", oe.Step).Msg("cannot open the database")
			return errReported
		}
		return err
	}
	// Deferred first, so it runs last: after the background goroutines stop.
	defer closeStore(st, log)

	if ln == nil {
		var lc net.ListenConfig
		if ln, err = lc.Listen(ctx, "tcp", cfg.Listen); err != nil {
			return listenError(err)
		}
	}
	log.Info().Str("addr", ln.Addr().String()).Str("version", version).Msg("serving")

	if err := board.RegisterMetrics(prometheus.DefaultRegisterer, st); err != nil {
		return fmt.Errorf("register metrics: %w", err)
	}
	key, err := altcha.RandomKey()
	if err != nil {
		return fmt.Errorf("proof-of-work key: %w", err)
	}
	pow, err := altcha.New(altcha.Config{HMACKey: key, Cost: cfg.EffectiveAltchaCost()}, altcha.NewMemoryStore())
	if err != nil {
		return fmt.Errorf("proof-of-work service: %w", err)
	}
	b := newBoard(board.Deps{
		Store: st, Altcha: pow, Log: log, Now: nowFn,
		MaxBoards: cfg.MaxBoards, Proxies: cfg.TrustedPrefixes(),
	})

	// Serve can return on a listener failure without ctx ending, so the
	// background goroutines stop on their own context.
	bg, stop := context.WithCancel(ctx)
	var wg sync.WaitGroup
	defer wg.Wait()
	defer stop()
	wg.Go(func() { b.RunSweeper(bg, sweepEvery) })
	wg.Go(func() { storage.Housekeeper{Store: st, Every: reapEvery, Now: nowFn, Log: log}.Run(bg) })

	h := server.NewHandler(server.Deps{
		Log: log, Version: version, Digest: digest, Web: web.Handler(),
		APIMiddleware: cors.Middleware(cfg.WebOrigin),
	}, b.Routes())
	return server.Serve(ctx, ln, h, log)
}

// closeStore closes the database; a failure is logged without its text.
func closeStore(st *storage.Store, log *logger.Logger) {
	if err := st.Close(); err != nil {
		log.Warn().Msg("closing the database failed")
	}
}

// listenError words a failed listen without the PRUNE_LISTEN value, which the
// OS and resolver errors embed. Only the errno text (address in use,
// permission denied) is kept.
func listenError(err error) error {
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return fmt.Errorf("cannot listen on PRUNE_LISTEN: %s", errno.Error())
	}
	return errors.New("cannot listen on PRUNE_LISTEN")
}
