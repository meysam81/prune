// Command prune is the prune server.
package main

import (
	"context"
	"errors"
	"os"
	"os/signal"
	"syscall"

	_ "time/tzdata"

	"github.com/meysam81/prune/internal/config"
	"github.com/meysam81/prune/internal/logger"
)

// version is bare (0.1.0) and set by -X main.version at release time.
var version = "dev"

// errReported marks an error already written to the log: main exits 1 without
// printing it again.
var errReported = errors.New("reported")

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := newApp(version, func(ctx context.Context) error {
		return runServer(ctx, version, nil)
	}).Run(ctx, os.Args)
	stop()
	if err == nil {
		return
	}
	if !errors.Is(err, errReported) {
		stderrLogger().Error().Msg(err.Error())
	}
	os.Exit(1)
}

// stderrLogger is the logger for what happens before the configuration is
// read: info level, colour only on a terminal.
func stderrLogger() *logger.Logger {
	return logger.New("info", !logger.UseColor(os.Stderr, config.NoColorEnv()))
}
