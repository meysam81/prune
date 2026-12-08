// Package config loads and validates prune's environment configuration.
package config

import (
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"

	"github.com/caarlos0/env/v11"
)

// logLevels are the levels github.com/meysam81/x/logging accepts.
var logLevels = []string{"debug", "info", "warn", "error", "critical"}

// Config is every setting the server reads from the environment.
type Config struct {
	// Listen is the address the HTTP server binds. The host is explicit so a
	// bare port never exposes the server on every interface by accident.
	Listen   string `env:"PRUNE_LISTEN" envDefault:"127.0.0.1:8080"`
	LogLevel string `env:"PRUNE_LOG_LEVEL" envDefault:"info"`
	// NoColor follows no-color.org: any non-empty value turns colour off.
	NoColor string `env:"NO_COLOR"`
}

// Load parses the environment. Call Validate on the result.
func Load() (*Config, error) {
	var c Config
	if err := env.Parse(&c); err != nil {
		return nil, fmt.Errorf("parse env: %w", err)
	}
	return &c, nil
}

// Color reports whether logs may use colour: NO_COLOR unset or empty.
func (c *Config) Color() bool { return c.NoColor == "" }

// Validate returns every configuration problem at once.
func (c *Config) Validate() (errs []string) {
	if msg := validListen(c.Listen); msg != "" {
		errs = append(errs, msg)
	}
	if !slices.Contains(logLevels, c.LogLevel) {
		errs = append(errs, "PRUNE_LOG_LEVEL must be one of "+strings.Join(logLevels, " "))
	}
	return errs
}

func validListen(addr string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "PRUNE_LISTEN must be host:port, e.g. 127.0.0.1:8080"
	}
	if host == "" {
		return "PRUNE_LISTEN needs an explicit host (127.0.0.1 or 0.0.0.0), not just a port"
	}
	if _, err := netip.ParseAddr(host); err != nil && !validHostname(host) {
		return "PRUNE_LISTEN host must be an IP address or a hostname"
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return "PRUNE_LISTEN port must be 1-65535"
	}
	return ""
}

func validHostname(h string) bool {
	return h != "" && !strings.ContainsAny(h, " /\\")
}
