package config

import (
	"strings"
	"testing"
)

func TestConfigDefaults(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "")
	t.Setenv("PRUNE_LOG_LEVEL", "")
	t.Setenv("NO_COLOR", "")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Listen != "127.0.0.1:8080" || c.LogLevel != "info" {
		t.Fatalf("defaults: %+v", c)
	}
	if errs := c.Validate(); len(errs) != 0 {
		t.Fatalf("defaults must validate, got %v", errs)
	}
}

func TestConfigValidate(t *testing.T) {
	tests := []struct {
		name, listen, level string
		wantErrs            int
		wantIn              string
	}{
		{"all-interfaces ok", "0.0.0.0:8080", "info", 0, ""},
		{"no host", ":8080", "info", 1, "explicit host"},
		{"port zero", "127.0.0.1:0", "info", 1, "PRUNE_LISTEN"},
		{"port too big", "127.0.0.1:70000", "info", 1, "PRUNE_LISTEN"},
		{"nonsense", "nonsense", "info", 1, "PRUNE_LISTEN"},
		{"bad level", "127.0.0.1:8080", "loud", 1, "debug info warn error critical"},
		{"both bad", "nonsense", "loud", 2, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("PRUNE_LISTEN", tt.listen)
			t.Setenv("PRUNE_LOG_LEVEL", tt.level)
			c, err := Load()
			if err != nil {
				t.Fatal(err)
			}
			errs := c.Validate()
			if len(errs) != tt.wantErrs {
				t.Fatalf("errs = %v, want %d", errs, tt.wantErrs)
			}
			if tt.wantIn != "" && !strings.Contains(strings.Join(errs, "|"), tt.wantIn) {
				t.Fatalf("errs %v lack %q", errs, tt.wantIn)
			}
		})
	}
}

func TestColor(t *testing.T) {
	if !(&Config{}).Color() || (&Config{NoColor: "1"}).Color() {
		t.Fatal("Color must follow NO_COLOR")
	}
}

func TestParseEnvNeverEchoesTheValue(t *testing.T) {
	t.Setenv("TEST_N", "s3cr3t-value")
	var bad struct {
		N int `env:"TEST_N"`
	}
	err := parseEnv(&bad)
	if err == nil || err.Error() != "TEST_N is not a valid value" {
		t.Fatalf("err = %v", err)
	}
	var req struct {
		R string `env:"TEST_REQ,required"`
	}
	err = parseEnv(&req)
	if err == nil || err.Error() != "TEST_REQ is required" {
		t.Fatalf("err = %v", err)
	}
	var both struct {
		N int    `env:"TEST_N"`
		R string `env:"TEST_REQ,required"`
	}
	err = parseEnv(&both)
	if err == nil || strings.Contains(err.Error(), "s3cr3t") || len(strings.Split(err.Error(), "\n")) != 2 {
		t.Fatalf("err = %v", err)
	}
}
