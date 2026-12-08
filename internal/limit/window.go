// Package limit holds prune's small in-memory limiters: a fixed window per
// key and an in-flight gate. Both take an injected clock where time matters
// and are keyed by comparable values (netip.Addr, board.ID), never text.
package limit

import (
	"sync"
	"time"
)

// DefaultMaxKeys bounds a Window when the caller passes 0.
const DefaultMaxKeys = 50_000

type bucket struct {
	start time.Time
	count int64
}

// Window is a fixed window per key: at most limit counted units per period,
// the window starting at a key's first count. When it holds maxKeys keys it
// sweeps; if still full a new key is admitted untracked (fail open: the other
// limits and the proof of work still bound the damage).
type Window[K comparable] struct {
	limit   int64
	per     time.Duration
	maxKeys int
	now     func() time.Time

	mu        sync.Mutex
	buckets   map[K]*bucket
	lastSweep time.Time
	sweeps    int // full sweeps run at capacity (observed by tests)
}

// NewWindow returns a Window. maxKeys <= 0 means DefaultMaxKeys; a nil now
// means time.Now.
func NewWindow[K comparable](limit int64, per time.Duration, maxKeys int, now func() time.Time) *Window[K] {
	if maxKeys <= 0 {
		maxKeys = DefaultMaxKeys
	}
	if now == nil {
		now = time.Now
	}
	return &Window[K]{limit: limit, per: per, maxKeys: maxKeys, now: now, buckets: make(map[K]*bucket)}
}

// live returns k's bucket when its window is still open, else nil. Callers
// hold mu. An expired bucket is dropped.
func (w *Window[K]) live(k K, now time.Time) *bucket {
	b, ok := w.buckets[k]
	if !ok {
		return nil
	}
	if now.Sub(b.start) >= w.per {
		delete(w.buckets, k)
		return nil
	}
	return b
}

// track returns a bucket for k, creating one when there is room; nil means
// the map is full and k goes untracked.
//
// Ceiling: at maxKeys the full sweep runs at most once a second (by the
// injected clock), so a flood of fresh keys cannot pin the mutex. Beyond
// maxKeys live keys the per-key limits do not apply to new keys until entries
// expire; the board-count limit and the proof of work are the backstops.
func (w *Window[K]) track(k K, now time.Time) *bucket {
	if b := w.live(k, now); b != nil {
		return b
	}
	if len(w.buckets) >= w.maxKeys {
		if now.Sub(w.lastSweep) >= time.Second {
			w.lastSweep = now
			w.sweeps++
			w.sweep(now)
		}
		if len(w.buckets) >= w.maxKeys {
			return nil
		}
	}
	b := &bucket{start: now}
	w.buckets[k] = b
	return b
}

// Allow counts n and returns ok when count+n stays within the limit;
// otherwise nothing is counted and retry is the time left in the window.
func (w *Window[K]) Allow(k K, n int64) (retry time.Duration, ok bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := w.now()
	if n > w.limit {
		if b := w.live(k, now); b != nil {
			return w.per - now.Sub(b.start), false
		}
		return w.per, false
	}
	b := w.track(k, now)
	if b == nil {
		return 0, true
	}
	if b.count+n > w.limit {
		return w.per - now.Sub(b.start), false
	}
	b.count += n
	return 0, true
}

// Charge counts n unconditionally.
func (w *Window[K]) Charge(k K, n int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if b := w.track(k, w.now()); b != nil {
		b.count += n
	}
}

// Over reports whether k has reached the limit, and when its window ends.
func (w *Window[K]) Over(k K) (retry time.Duration, over bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := w.now()
	b := w.live(k, now)
	if b == nil || b.count < w.limit {
		return 0, false
	}
	return w.per - now.Sub(b.start), true
}

// Sweep drops expired windows. The owner calls it on a timer.
func (w *Window[K]) Sweep() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.sweep(w.now())
}

func (w *Window[K]) sweep(now time.Time) {
	for k, b := range w.buckets {
		if now.Sub(b.start) >= w.per {
			delete(w.buckets, k)
		}
	}
}

// Len is the number of tracked keys.
func (w *Window[K]) Len() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.buckets)
}
