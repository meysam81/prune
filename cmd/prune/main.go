// Command prune is the prune server.
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	_ "time/tzdata"

	"github.com/urfave/cli/v3"
)

// version is bare (0.1.0) and set by -X main.version at release time.
var version = "dev"

func main() {
	if err := runApp(); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func runApp() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	app := &cli.Command{
		Name:           "prune",
		Usage:          "Prune board server",
		Version:        version,
		DefaultCommand: "server",
		Commands:       []*cli.Command{serverCommand(version)},
	}
	return app.Run(ctx, os.Args)
}
