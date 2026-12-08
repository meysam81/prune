package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"time"

	"github.com/urfave/cli/v3"

	"github.com/meysam81/prune/internal/config"
)

const healthcheckTimeout = 3 * time.Second

func healthcheckCommand() *cli.Command {
	return &cli.Command{
		Name:  "healthcheck",
		Usage: "Exit 0 when the local server answers /readyz with 200 (the container probe)",
		Action: func(ctx context.Context, cmd *cli.Command) error {
			if err := noArgs(cmd); err != nil {
				return err
			}
			cfg, err := config.Load()
			if err != nil {
				return err
			}
			return healthcheck(ctx, cfg.Listen, healthcheckTimeout)
		},
	}
}

// healthcheckURL is the /readyz URL for a listen address. An empty or
// unspecified host (":8080", 0.0.0.0, [::]) is dialled on 127.0.0.1.
func healthcheckURL(listen string) string {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return "http://" + listen + "/readyz"
	}
	if ip, perr := netip.ParseAddr(host); host == "" || (perr == nil && ip.IsUnspecified()) {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/readyz"
}

// healthcheck asks the server on listen for /readyz and succeeds on 200. A
// redirect or any other status fails. It prints nothing.
func healthcheck(ctx context.Context, listen string, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, healthcheckURL(listen), http.NoBody)
	if err != nil {
		return errors.New("healthcheck: bad listen address")
	}
	client := &http.Client{
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport:     &http.Transport{Proxy: nil},
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("healthcheck: the server did not answer")
	}
	if err := resp.Body.Close(); err != nil {
		return errors.New("healthcheck: closing the response failed")
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck: /readyz answered %d", resp.StatusCode)
	}
	return nil
}
