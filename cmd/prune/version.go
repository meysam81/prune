package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/urfave/cli/v3"
)

const commandNames = "server version healthcheck"

// newApp builds the command tree. serve runs the server command. There is no
// default command: an unknown word is an error, never a server start.
func newApp(version string, serve func(ctx context.Context) error) *cli.Command {
	// The bare version, one line, for `prune version` and `prune --version`.
	cli.VersionPrinter = func(cmd *cli.Command) {
		if _, err := fmt.Fprintln(cmd.Root().Writer, cmd.Root().Version); err != nil {
			stderrLogger().Error().Msg("write the version failed")
		}
	}
	return &cli.Command{
		Name:    "prune",
		Usage:   "Prune board server",
		Version: version,
		Commands: []*cli.Command{
			{
				Name:  "server",
				Usage: "Run the HTTP server (configured through PRUNE_* environment variables)",
				Action: func(ctx context.Context, cmd *cli.Command) error {
					if err := noArgs(cmd); err != nil {
						return err
					}
					return serve(ctx)
				},
			},
			{
				Name:  "version",
				Usage: "Print the version",
				Action: func(_ context.Context, cmd *cli.Command) error {
					if err := noArgs(cmd); err != nil {
						return err
					}
					_, err := fmt.Fprintln(cmd.Root().Writer, version)
					return err
				},
			},
			healthcheckCommand(),
		},
		Action: func(_ context.Context, cmd *cli.Command) error {
			if cmd.Args().Len() == 0 {
				root := cmd.Root()
				out := root.Writer
				root.Writer = root.ErrWriter
				err := cli.ShowRootCommandHelp(root)
				root.Writer = out
				if err != nil {
					return err
				}
				return fmt.Errorf("a command is required (%s)", commandNames)
			}
			return unknownCommand(cmd.Args().First())
		},
	}
}

// noArgs refuses a stray positional argument: a command takes none, and a
// typo must not run it quietly.
func noArgs(cmd *cli.Command) error {
	if cmd.Args().Len() > 0 {
		return fmt.Errorf("unexpected argument %q for %s", cmd.Args().First(), cmd.Name)
	}
	return nil
}

func unknownCommand(name string) error {
	msg := fmt.Sprintf("unknown command %q", name)
	if guess := suggest(name, strings.Fields(commandNames)); guess != "" {
		msg += fmt.Sprintf(" (did you mean %q?)", guess)
	}
	return errors.New(msg)
}

// suggest returns the name within edit distance 2 of in, or one it is a
// prefix of. It only words an error: it never runs anything.
func suggest(in string, names []string) string {
	best, bestDist := "", 3
	for _, n := range names {
		if strings.HasPrefix(n, in) && in != "" {
			return n
		}
		if d := editDistance(in, n); d < bestDist {
			best, bestDist = n, d
		}
	}
	return best
}

func editDistance(a, b string) int {
	prev := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur := make([]int, len(b)+1)
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev = cur
	}
	return prev[len(b)]
}
