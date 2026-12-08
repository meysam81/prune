package main

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// run executes the app in process with a serve stub that fails the test when
// it is reached; it never starts a server.
func run(t *testing.T, args ...string) (stdout, stderr string, served int, err error) {
	t.Helper()
	app := newApp("0.1.0", func(context.Context) error {
		served++
		return nil
	})
	var out, errOut bytes.Buffer
	app.Writer, app.ErrWriter = &out, &errOut
	err = app.Run(t.Context(), append([]string{"prune"}, args...))
	return out.String(), errOut.String(), served, err
}

func TestUnknownCommandNeverStartsTheServer(t *testing.T) {
	tests := []struct {
		arg  string
		want string
	}{
		{"bogus", `unknown command "bogus"`},
		{"verison", `did you mean "version"?`},
		{"serve", `did you mean "server"?`},
		{"health", `did you mean "healthcheck"?`},
	}
	for _, tt := range tests {
		_, _, served, err := run(t, tt.arg)
		if served != 0 {
			t.Fatalf("%s: the server was started", tt.arg)
		}
		if err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Fatalf("%s: err = %v, want %q", tt.arg, err, tt.want)
		}
	}
	_, _, _, err := run(t, "bogus")
	if err != nil && strings.Contains(err.Error(), "did you mean") {
		t.Fatalf("a far-off name got a suggestion: %v", err)
	}
}

func TestNoCommandIsAnError(t *testing.T) {
	_, stderr, served, err := run(t)
	if err == nil || served != 0 {
		t.Fatalf("err = %v, served = %d", err, served)
	}
	if !strings.Contains(stderr, "server") {
		t.Fatalf("help went elsewhere than stderr: %q", stderr)
	}
}

func TestVersionOutputs(t *testing.T) {
	for _, args := range [][]string{{"version"}, {"--version"}} {
		out, _, served, err := run(t, args...)
		if err != nil || served != 0 || out != "0.1.0\n" {
			t.Fatalf("%v: out %q served %d err %v", args, out, served, err)
		}
	}
}

func TestServerCommandCallsServe(t *testing.T) {
	_, _, served, err := run(t, "server")
	if err != nil || served != 1 {
		t.Fatalf("served = %d, err = %v", served, err)
	}
}

func TestHealthcheckURL(t *testing.T) {
	tests := map[string]string{
		":8080":          "http://127.0.0.1:8080/readyz",
		"0.0.0.0:8080":   "http://127.0.0.1:8080/readyz",
		"[::]:8080":      "http://127.0.0.1:8080/readyz",
		"127.0.0.1:9":    "http://127.0.0.1:9/readyz",
		"localhost:9":    "http://localhost:9/readyz",
		"[::1]:9":        "http://[::1]:9/readyz",
		"192.0.2.10:443": "http://192.0.2.10:443/readyz",
	}
	for in, want := range tests {
		if got := healthcheckURL(in); got != want {
			t.Errorf("healthcheckURL(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestHealthcheck(t *testing.T) {
	tests := []struct {
		name    string
		handler http.HandlerFunc
		ok      bool
	}{
		{"200", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }, true},
		{"503", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }, false},
		{"redirect", func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/readyz" {
				http.Redirect(w, r, "/", http.StatusFound)
				return
			}
			w.WriteHeader(http.StatusOK)
		}, false},
		{"slow", func(w http.ResponseWriter, _ *http.Request) {
			time.Sleep(300 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
		}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := httptest.NewServer(tt.handler)
			defer srv.Close()
			listen := strings.TrimPrefix(srv.URL, "http://")
			err := healthcheck(t.Context(), listen, 100*time.Millisecond)
			if (err == nil) != tt.ok {
				t.Fatalf("err = %v, want ok = %v", err, tt.ok)
			}
		})
	}
	srv := httptest.NewServer(http.NotFoundHandler())
	listen := strings.TrimPrefix(srv.URL, "http://")
	srv.Close()
	if err := healthcheck(t.Context(), listen, time.Second); err == nil {
		t.Fatal("a closed port passed")
	}
}

func TestConfigErrorsAreLoggedOnceAndReported(t *testing.T) {
	t.Setenv("PRUNE_LISTEN", "not-an-address-xyz")
	t.Setenv("PRUNE_LOG_LEVEL", "info")
	read := captureStderr(t)
	err := runServer(t.Context(), "1.2.3", nil)
	out := read()
	if !errors.Is(err, errReported) {
		t.Fatalf("err = %v, want errReported", err)
	}
	if n := strings.Count(out, "PRUNE_LISTEN"); n != 1 {
		t.Fatalf("PRUNE_LISTEN logged %d times:\n%s", n, out)
	}
	if strings.Contains(out, "xyz") {
		t.Fatalf("the value was echoed:\n%s", out)
	}
}

func TestStrayArgumentsAreErrors(t *testing.T) {
	for _, cmd := range []string{"server", "version", "healthcheck"} {
		out, _, served, err := run(t, cmd, "extra")
		if err == nil || !strings.Contains(err.Error(), `unexpected argument "extra"`) {
			t.Fatalf("%s extra: err = %v", cmd, err)
		}
		if served != 0 || out != "" {
			t.Fatalf("%s extra ran: served %d, out %q", cmd, served, out)
		}
	}
}
