package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"

	"github.com/urfave/cli/v3"

	"github.com/meysam81/prune/internal/buildinfo"
	"github.com/meysam81/prune/internal/config"
	"github.com/meysam81/prune/internal/logger"
	"github.com/meysam81/prune/internal/server"
)

// digestFn is a test seam for the running executable's digest.
var digestFn = buildinfo.ExecutableDigest

func serverCommand(version string) *cli.Command {
	return &cli.Command{
		Name:  "server",
		Usage: "Run the HTTP server (configured through PRUNE_* environment variables)",
		Action: func(ctx context.Context, _ *cli.Command) error {
			return runServer(ctx, version, nil)
		},
	}
}

// runServer serves until ctx ends. A nil ln means listen on the configured
// address.
func runServer(ctx context.Context, version string, ln net.Listener) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if problems := cfg.Validate(); len(problems) > 0 {
		fmt.Fprintln(os.Stderr, "invalid configuration:")
		for _, p := range problems {
			fmt.Fprintln(os.Stderr, "  "+p)
		}
		return errors.New("invalid configuration")
	}
	log := logger.New(cfg.LogLevel, !cfg.Color())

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
			return fmt.Errorf("listen on %s: %w", cfg.Listen, err)
		}
	}
	log.Info().Str("addr", ln.Addr().String()).Str("version", version).Msg("serving")

	h := server.NewHandler(server.Deps{Log: log, Version: version, Digest: digest})
	return server.Serve(ctx, ln, h, log)
}
