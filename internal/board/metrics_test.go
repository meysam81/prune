package board_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/meysam81/prune/internal/board"
)

type counter struct {
	n   atomic.Int64
	err atomic.Pointer[error]
}

func (c *counter) Count(context.Context) (int, error) {
	if e := c.err.Load(); e != nil {
		return 0, *e
	}
	return int(c.n.Load()), nil
}

func scrape(t *testing.T, reg *prometheus.Registry) string {
	t.Helper()
	rec := httptest.NewRecorder()
	promhttp.HandlerFor(reg, promhttp.HandlerOpts{}).ServeHTTP(rec, httptest.NewRequest("GET", "/metrics", nil))
	if rec.Code != 200 {
		t.Fatalf("scrape = %d", rec.Code)
	}
	return rec.Body.String()
}

func TestGaugeReportsCount(t *testing.T) {
	reg := prometheus.NewRegistry()
	c := &counter{}
	c.n.Store(3)
	if err := board.RegisterMetrics(reg, c); err != nil {
		t.Fatal(err)
	}
	out := scrape(t, reg)
	if !strings.Contains(out, "prune_boards 3\n") || !strings.Contains(out, "# HELP prune_boards Boards stored.") {
		t.Fatalf("scrape:\n%s", out)
	}
}

func TestGaugeFollowsStore(t *testing.T) {
	reg := prometheus.NewRegistry()
	c := &counter{}
	if err := board.RegisterMetrics(reg, c); err != nil {
		t.Fatal(err)
	}
	if out := scrape(t, reg); !strings.Contains(out, "prune_boards 0\n") {
		t.Fatalf("first scrape:\n%s", out)
	}
	c.n.Store(7)
	if out := scrape(t, reg); !strings.Contains(out, "prune_boards 7\n") {
		t.Fatalf("second scrape:\n%s", out)
	}
}

func TestGaugeNaNOnError(t *testing.T) {
	reg := prometheus.NewRegistry()
	c := &counter{}
	e := errors.New("db gone")
	c.err.Store(&e)
	if err := board.RegisterMetrics(reg, c); err != nil {
		t.Fatal(err)
	}
	if out := scrape(t, reg); !strings.Contains(out, "prune_boards NaN\n") {
		t.Fatalf("scrape:\n%s", out)
	}
}

func TestRegisterTwiceReplaces(t *testing.T) {
	reg := prometheus.NewRegistry()
	a, b := &counter{}, &counter{}
	a.n.Store(1)
	b.n.Store(2)
	if err := board.RegisterMetrics(reg, a); err != nil {
		t.Fatal(err)
	}
	if err := board.RegisterMetrics(reg, b); err != nil {
		t.Fatalf("second registration: %v", err)
	}
	out := scrape(t, reg)
	if !strings.Contains(out, "prune_boards 2\n") || strings.Count(out, "\nprune_boards ") != 1 {
		t.Fatalf("scrape:\n%s", out)
	}
}
