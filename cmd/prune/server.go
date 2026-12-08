package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"syscall"

	"github.com/meysam81/prune/internal/buildinfo"
	"github.com/meysam81/prune/internal/config"
	"github.com/meysam81/prune/internal/logger"
	"github.com/meysam81/prune/internal/server"
	"github.com/meysam81/prune/internal/web"
)

// digestFn is a test seam for the running executable's digest.
var digestFn = buildinfo.ExecutableDigest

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

	if ln == nil {
		var lc net.ListenConfig
		if ln, err = lc.Listen(ctx, "tcp", cfg.Listen); err != nil {
			return listenError(err)
		}
	}
	log.Info().Str("addr", ln.Addr().String()).Str("version", version).Msg("serving")

	h := server.NewHandler(server.Deps{Log: log, Version: version, Digest: digest, Web: web.Handler()})
	return server.Serve(ctx, ln, h, log)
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
