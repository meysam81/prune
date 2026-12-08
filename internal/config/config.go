// Package config loads and validates prune's environment configuration.
package config

import (
	"errors"
	"net"
	"net/netip"
	"net/url"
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
	// DBPath is the SQLite file. No `required` tag: `prune healthcheck` loads
	// without validating and needs no database; Validate refuses an empty one.
	DBPath string `env:"PRUNE_DB_PATH"`
	// WebOrigin is the one browser origin CORS admits; empty means no CORS.
	WebOrigin string `env:"PRUNE_WEB_ORIGIN"`
	// TrustedProxies are the CIDRs whose X-Forwarded-For the server believes.
	TrustedProxies []string `env:"PRUNE_TRUSTED_PROXIES" envSeparator:","`
	MaxBoards      int      `env:"PRUNE_MAX_BOARDS" envDefault:"2000"`
	// AltchaCost is the proof-of-work cost; 0 means DefaultAltchaCost.
	AltchaCost int `env:"PRUNE_ALTCHA_COST"`
}

// DefaultAltchaCost is the cost used when PRUNE_ALTCHA_COST is 0. It is the
// library default (about 240 ms); the owner's answer to spec 13.2 (O6)
// changes this one constant.
const DefaultAltchaCost = 5000

// MinAltchaCost and MaxAltchaCost bound an explicit PRUNE_ALTCHA_COST (spec
// 7.3). The client refuses a challenge above MaxAltchaCost.
const (
	MinAltchaCost = 1000
	MaxAltchaCost = 50000
)

// EffectiveAltchaCost is AltchaCost with 0 resolved to the default.
func (c *Config) EffectiveAltchaCost() int {
	if c.AltchaCost == 0 {
		return DefaultAltchaCost
	}
	return c.AltchaCost
}

// TrustedPrefixes returns the parsed TrustedProxies. Call it after Validate
// returned no errors: an entry that does not parse is skipped.
func (c *Config) TrustedPrefixes() []netip.Prefix {
	out := make([]netip.Prefix, 0, len(c.TrustedProxies))
	for _, s := range c.TrustedProxies {
		if p, err := netip.ParsePrefix(s); err == nil {
			out = append(out, p)
		}
	}
	return out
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
	if msg := validDBPath(c.DBPath); msg != "" {
		errs = append(errs, msg)
	}
	if !validWebOrigin(c.WebOrigin) {
		errs = append(errs, "PRUNE_WEB_ORIGIN must be an https origin or http://localhost[:port], with a port from 1 to 65535 when given")
	}
	if !validProxies(c.TrustedProxies) {
		errs = append(errs, "PRUNE_TRUSTED_PROXIES must be a comma-separated list of CIDRs, none of length zero")
	}
	if c.MaxBoards < 1 {
		errs = append(errs, "PRUNE_MAX_BOARDS must be at least 1")
	}
	if c.AltchaCost != 0 && (c.AltchaCost < MinAltchaCost || c.AltchaCost > MaxAltchaCost) {
		errs = append(errs, "PRUNE_ALTCHA_COST must be 0 or between "+strconv.Itoa(MinAltchaCost)+" and "+strconv.Itoa(MaxAltchaCost))
	}
	return errs
}

func validDBPath(p string) string {
	if strings.TrimSpace(p) == "" {
		return "PRUNE_DB_PATH is required"
	}
	if strings.HasPrefix(strings.ToLower(p), "file:") || p == ":memory:" || strings.HasSuffix(p, "/") {
		return "PRUNE_DB_PATH must be a plain file path"
	}
	return ""
}

// validWebOrigin accepts "" or exactly scheme://host[:port] in lower case:
// https anywhere, http only for localhost.
func validWebOrigin(v string) bool {
	if v == "" {
		return true
	}
	u, err := url.Parse(v)
	if err != nil || v != strings.ToLower(v) || u.Host == "" || u.Scheme+"://"+u.Host != v {
		return false
	}
	if strings.HasSuffix(u.Host, ":") { // a colon with no port
		return false
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
			return false
		}
	}
	switch u.Scheme {
	case "https":
		return true
	case "http":
		return u.Hostname() == "localhost"
	}
	return false
}

func validProxies(list []string) bool {
	for _, s := range list {
		// A zero-length prefix would trust every X-Forwarded-For.
		if p, err := netip.ParsePrefix(s); err != nil || p.Bits() == 0 {
			return false
		}
	}
	return true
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
