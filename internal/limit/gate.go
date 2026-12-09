package limit

import "sync"

// Gate counts transfers in flight: total across the instance and perKey for
// one key. A key whose count returns to zero is deleted.
type Gate[K comparable] struct {
	total, perKey int

	mu     sync.Mutex
	used   int
	counts map[K]int
}

// NewGate returns a Gate.
func NewGate[K comparable](total, perKey int) *Gate[K] {
	return &Gate[K]{total: total, perKey: perKey, counts: make(map[K]int)}
}

// Acquire takes a slot for k. release gives it back and is idempotent.
func (g *Gate[K]) Acquire(k K) (release func(), ok bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.used >= g.total || g.counts[k] >= g.perKey {
		return nil, false
	}
	g.used++
	g.counts[k]++
	var once sync.Once
	return func() {
		once.Do(func() {
			g.mu.Lock()
			defer g.mu.Unlock()
			g.used--
			if g.counts[k]--; g.counts[k] <= 0 {
				delete(g.counts, k)
			}
		})
	}, true
}

// InUse is the number of slots held across all keys.
func (g *Gate[K]) InUse() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.used
}

// Len is the number of keys holding at least one slot.
func (g *Gate[K]) Len() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.counts)
}
