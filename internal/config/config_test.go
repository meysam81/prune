package config

import (
	"strings"
	"testing"
)

func TestConfigDefaults(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "")
	t.Setenv("PRUNE_LOG_LEVEL", "")
	t.Setenv("NO_COLOR", "")
	t.Setenv("PRUNE_DB_PATH", "/data/prune.db")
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
			t.Setenv("PRUNE_DB_PATH", "/data/prune.db")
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

// validated loads the environment with a valid database path plus the given
// overrides and returns Validate's messages.
func validated(t *testing.T, kv map[string]string) (*Config, []string) {
	t.Helper()
	for _, k := range []string{"PRUNE_DB_PATH", "PRUNE_WEB_ORIGIN", "PRUNE_TRUSTED_PROXIES", "PRUNE_MAX_BOARDS", "PRUNE_ALTCHA_COST"} {
		t.Setenv(k, "")
	}
	t.Setenv("PRUNE_DB_PATH", "/data/prune.db")
	for k, v := range kv {
		t.Setenv(k, v)
	}
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	errs := c.Validate()
	return c, errs
}

func TestValidateDBPath(t *testing.T) {
	for _, tt := range []struct {
		path string
		ok   bool
	}{
		{"", false}, {"file:x.db", false}, {"FILE:x", false}, {":memory:", false}, {"/data/", false},
		{"/data/prune.db", true}, {"prune.db", true},
	} {
		_, errs := validated(t, map[string]string{"PRUNE_DB_PATH": tt.path})
		if (len(errs) == 0) != tt.ok {
			t.Errorf("path %q: errs = %v", tt.path, errs)
		}
	}
}

func TestValidateWebOrigin(t *testing.T) {
	for _, tt := range []struct {
		v  string
		ok bool
	}{
		{"https://prune.day", true}, {"https://app.example.com:8443", true}, {"http://localhost", true},
		{"http://localhost:4321", true}, {"", true},
		{"http://prune.day", false}, {"https://prune.day/", false}, {"https://prune.day/x", false},
		{"https://u@prune.day", false}, {"https://prune.day?x=1", false}, {"ftp://x", false},
		{"http://localhost.evil.com", false},
		{"https://prune.day:", false}, {"https://prune.day:0", false}, {"https://prune.day:65536", false}, {"http://localhost:", false}, {"https://prune.day:443", true}, {"localhost:80", false}, {"https://prune.day#f", false},
	} {
		_, errs := validated(t, map[string]string{"PRUNE_WEB_ORIGIN": tt.v})
		if (len(errs) == 0) != tt.ok {
			t.Errorf("origin %q: errs = %v", tt.v, errs)
		}
	}
}

func TestValidateTrustedProxies(t *testing.T) {
	for _, tt := range []struct {
		v  string
		ok bool
	}{
		{"127.0.0.0/8,::1/128", true}, {"", true}, {"127.0.0.1", false}, {"0.0.0.0/0", false}, {"::/0", false}, {"10.0.0.0/8,0.0.0.0/0", false}, {"10.0.0.0/8,", false}, {"nonsense", false},
	} {
		c, errs := validated(t, map[string]string{"PRUNE_TRUSTED_PROXIES": tt.v})
		if (len(errs) == 0) != tt.ok {
			t.Errorf("proxies %q: errs = %v", tt.v, errs)
		}
		if tt.ok && tt.v != "" && len(c.TrustedPrefixes()) != 2 {
			t.Errorf("prefixes = %v", c.TrustedPrefixes())
		}
	}
}

func TestValidateMaxBoards(t *testing.T) {
	for v, ok := range map[string]bool{"0": false, "-1": false, "1": true, "2000": true} {
		_, errs := validated(t, map[string]string{"PRUNE_MAX_BOARDS": v})
		if (len(errs) == 0) != ok {
			t.Errorf("max boards %s: errs = %v", v, errs)
		}
	}
}

func TestValidateAltchaCost(t *testing.T) {
	for v, ok := range map[string]bool{
		"-1": false, "1": false, "999": false, "50001": false, "10000000": false,
		"0": true, "1000": true, "5000": true, "50000": true,
	} {
		_, errs := validated(t, map[string]string{"PRUNE_ALTCHA_COST": v})
		if (len(errs) == 0) != ok {
			t.Errorf("altcha cost %s: errs = %v", v, errs)
		}
	}
}

func TestDefaultsAfterLoad(t *testing.T) {
	c, errs := validated(t, nil)
	if len(errs) != 0 {
		t.Fatal(errs)
	}
	if c.MaxBoards != 2000 || c.AltchaCost != 0 || c.EffectiveAltchaCost() != DefaultAltchaCost {
		t.Fatalf("defaults: %+v", c)
	}
	c.AltchaCost = 7000
	if c.EffectiveAltchaCost() != 7000 {
		t.Fatal("explicit cost must win")
	}
}

func TestErrorsNeverEchoValues(t *testing.T) {
	for _, name := range []string{"PRUNE_DB_PATH", "PRUNE_WEB_ORIGIN", "PRUNE_TRUSTED_PROXIES"} {
		_, errs := validated(t, map[string]string{name: "file:SENTINEL/"})
		if len(errs) == 0 {
			t.Fatalf("%s: sentinel accepted", name)
		}
		if strings.Contains(strings.Join(errs, "|"), "SENTINEL") {
			t.Errorf("%s: error echoes the value: %v", name, errs)
		}
	}
}

func TestEnvParseErrorsNeverEchoValues(t *testing.T) {
	for _, name := range []string{"PRUNE_MAX_BOARDS", "PRUNE_ALTCHA_COST"} {
		t.Setenv(name, "SENTINEL")
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), name) || strings.Contains(err.Error(), "SENTINEL") {
			t.Errorf("%s: err = %v", name, err)
		}
		t.Setenv(name, "")
	}
}
