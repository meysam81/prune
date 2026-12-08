// Package config loads and validates prune's environment configuration.
package config

import (
	"errors"
	"net"
	"net/netip"
	"os"
	"reflect"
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

// Load parses the environment. Call Validate on the result. A parse error
// names the variable and never the value (it may be a secret): it is a
// joined error with one entry per variable.
func Load() (*Config, error) {
	var c Config
	if err := parseEnv(&c); err != nil {
		return nil, err
	}
	return &c, nil
}

// parseEnv fills dst (a pointer to a struct) from the environment. The
// library's errors embed the raw value, so each is replaced by a message that
// holds the variable's name only.
func parseEnv(dst any) error {
	err := env.Parse(dst)
	if err == nil {
		return nil
	}
	var agg env.AggregateError
	errs := []error{err}
	if errors.As(err, &agg) {
		errs = agg.Errors
	}
	var msgs []error
	for _, e := range errs {
		msgs = append(msgs, errors.New(envErrorMessage(dst, e)))
	}
	return errors.Join(msgs...)
}

func envErrorMessage(dst any, err error) string {
	var (
		parseErr env.ParseError
		unset    env.VarIsNotSetError
		empty    env.EmptyVarError
		noParser env.NoParserError
	)
	switch {
	case errors.As(err, &unset):
		return unset.Key + " is required"
	case errors.As(err, &empty):
		return empty.Key + " is required"
	case errors.As(err, &parseErr):
		return envName(dst, parseErr.Name) + " is not a valid value"
	case errors.As(err, &noParser):
		return envName(dst, noParser.Name) + " is not a valid value"
	default:
		return "the environment is not valid"
	}
}

// envName maps a struct field name to its env tag, the variable's name.
func envName(dst any, field string) string {
	t := reflect.TypeOf(dst)
	if t != nil && t.Kind() == reflect.Pointer {
		if f, ok := t.Elem().FieldByName(field); ok {
			if name, _, _ := strings.Cut(f.Tag.Get("env"), ","); name != "" {
				return name
			}
		}
	}
	return "a variable"
}

// NoColorEnv is the NO_COLOR value, readable before the rest of the
// configuration is (an error in it must still be logged).
func NoColorEnv() string { return os.Getenv("NO_COLOR") } //nolint:forbidigo // read before Load can succeed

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
