package limit

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

func newClock() *clock { return &clock{t: time.Unix(1_800_000_000, 0)} }

func TestWindowAllowsLimitThenRefuses(t *testing.T) {
	c := newClock()
	w := NewWindow[int](5, time.Hour, 100, c.now)
	for i := 0; i < 5; i++ {
		if _, ok := w.Allow(1, 1); !ok {
			t.Fatalf("attempt %d refused", i+1)
		}
	}
	if retry, ok := w.Allow(1, 1); ok || retry != time.Hour {
		t.Fatalf("sixth = %v, %v", retry, ok)
	}
	c.advance(30 * time.Minute)
	if retry, ok := w.Allow(1, 1); ok || retry != 30*time.Minute {
		t.Fatalf("after 30m = %v, %v", retry, ok)
	}
}

func TestWindowResetsAfterPeriod(t *testing.T) {
	c := newClock()
	w := NewWindow[int](1, time.Minute, 100, c.now)
	w.Allow(1, 1)
	if _, ok := w.Allow(1, 1); ok {
		t.Fatal("second admitted")
	}
	c.advance(time.Minute)
	if _, ok := w.Allow(1, 1); !ok {
		t.Fatal("window did not reset")
	}
}

func TestWindowKeysIndependent(t *testing.T) {
	w := NewWindow[string](1, time.Hour, 100, newClock().now)
	w.Allow("a", 1)
	if _, ok := w.Allow("b", 1); !ok {
		t.Fatal("key b throttled by key a")
	}
}

func TestWindowChargeAndOver(t *testing.T) {
	c := newClock()
	const mib = 1 << 20
	w := NewWindow[int](64*mib, time.Hour, 100, c.now)
	if _, over := w.Over(1); over {
		t.Fatal("over before any charge")
	}
	w.Charge(1, 64*mib)
	if retry, over := w.Over(1); !over || retry != time.Hour {
		t.Fatalf("over = %v, %v", retry, over)
	}
	c.advance(time.Hour)
	if _, over := w.Over(1); over {
		t.Fatal("still over after the period")
	}
}

func TestWindowAllowDoesNotCountRefused(t *testing.T) {
	w := NewWindow[int](5, time.Hour, 100, newClock().now)
	if _, ok := w.Allow(1, 6); ok {
		t.Fatal("6 > limit admitted")
	}
	if _, ok := w.Allow(1, 5); !ok {
		t.Fatal("a refused request consumed budget")
	}
}

func TestWindowSweepDropsExpired(t *testing.T) {
	c := newClock()
	w := NewWindow[int](5, time.Minute, 100, c.now)
	w.Allow(1, 1)
	w.Allow(2, 1)
	c.advance(time.Minute)
	w.Sweep()
	if w.Len() != 0 {
		t.Fatalf("len = %d", w.Len())
	}
}

func TestWindowBounded(t *testing.T) {
	w := NewWindow[int](1, time.Hour, 3, newClock().now)
	for k := 1; k <= 3; k++ {
		w.Allow(k, 1)
	}
	if _, ok := w.Allow(4, 1); !ok {
		t.Fatal("untracked key refused")
	}
	if _, ok := w.Allow(4, 1); !ok {
		t.Fatal("untracked key was tracked")
	}
	w.Charge(5, 1)
	if w.Len() != 3 {
		t.Fatalf("len = %d", w.Len())
	}
	if _, ok := w.Allow(1, 1); ok {
		t.Fatal("tracked key lost its count")
	}
}

func TestWindowConcurrent(t *testing.T) {
	w := NewWindow[int](100, time.Hour, 100, newClock().now)
	var admitted atomic.Int64
	var wg sync.WaitGroup
	for g := 0; g < 50; g++ {
		wg.Go(func() {
			for i := 0; i < 10; i++ {
				if _, ok := w.Allow(1, 1); ok {
					admitted.Add(1)
				}
			}
		})
	}
	wg.Wait()
	if admitted.Load() != 100 {
		t.Fatalf("admitted %d, want exactly 100", admitted.Load())
	}
}

// A table at capacity sweeps at most once a second by the injected clock, so a
// flood of fresh keys cannot pin the mutex.
func TestWindowSweepAtCapacityIsRateLimited(t *testing.T) {
	c := newClock()
	w := NewWindow[int](1, time.Hour, 3, c.now)
	for k := 1; k <= 3; k++ {
		w.Allow(k, 1)
	}
	for k := 100; k < 300; k++ {
		if _, ok := w.Allow(k, 1); !ok {
			t.Fatalf("untracked key %d refused", k)
		}
	}
	if w.sweeps != 1 {
		t.Fatalf("%d sweeps inside one second, want 1", w.sweeps)
	}
	c.advance(time.Second)
	w.Allow(1000, 1)
	if w.sweeps != 2 {
		t.Fatalf("%d sweeps after the second passed, want 2", w.sweeps)
	}
	for k := 1; k <= 3; k++ {
		if _, ok := w.Allow(k, 1); ok {
			t.Fatalf("tracked key %d lost its count", k)
		}
	}
	if w.Len() != 3 {
		t.Fatalf("len = %d", w.Len())
	}
	c.advance(time.Hour)
	if _, ok := w.Allow(5000, 1); !ok {
		t.Fatal("new key refused")
	}
	if w.Len() != 1 {
		t.Fatalf("expired entries not reclaimed: len = %d", w.Len())
	}
}
