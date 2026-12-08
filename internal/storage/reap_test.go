package storage

import (
	"context"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/logger"
)

const today = 20_000

func idN(i int) board.ID {
	var b board.ID
	b[0], b[1] = byte(i>>8), byte(i)
	return b
}

// seed creates board i with the given days and ver (ver > 1 through Update).
func seed(t *testing.T, s *Store, i int, created, lastSeen, ver int64) {
	t.Helper()
	n := sample(1, created)
	n.ID = idN(i)
	if err := s.Create(t.Context(), n, 10_000); err != nil {
		t.Fatal(err)
	}
	if ver > 1 {
		if ok, err := s.Update(t.Context(), n.ID, 1, upd(byte(ver)), created); err != nil || !ok {
			t.Fatal(ok, err)
		}
	}
	if lastSeen != created {
		if err := s.Touch(t.Context(), n.ID, lastSeen); err != nil {
			t.Fatal(err)
		}
	}
}

func exists(t *testing.T, s *Store, i int) bool {
	t.Helper()
	_, err := s.Header(t.Context(), idN(i))
	if err != nil && !errors.Is(err, board.ErrNotFound) {
		t.Fatal(err)
	}
	return err == nil
}

func TestReapUnvisitedRule(t *testing.T) {
	s := newStore(t)
	for i, c := range []struct {
		created, lastSeen, ver int64
		goes                   bool
	}{
		{today - 31, today - 31, 1, true},
		{today - 31, today - 31, 4, true},
		{today - 31, today - 30, 1, false}, // read on a later day from a second device
		{today - 30, today - 30, 1, false}, // exactly 30 days
		{today - 31, today, 1, false},
	} {
		seed(t, s, i, c.created, c.lastSeen, c.ver)
	}
	res, err := s.Reap(t.Context(), today)
	if err != nil {
		t.Fatal(err)
	}
	if res.Unvisited != 2 || res.Idle != 0 {
		t.Fatalf("result = %+v", res)
	}
	for i, goes := range []bool{true, true, false, false, false} {
		if exists(t, s, i) == goes {
			t.Errorf("board %d: exists = %v, want %v", i, !goes, goes)
		}
	}
}

func TestReapIdleRule(t *testing.T) {
	s := newStore(t)
	seed(t, s, 0, today-400, today-366, 3)
	seed(t, s, 1, today-400, today-365, 3)
	res, err := s.Reap(t.Context(), today)
	if err != nil {
		t.Fatal(err)
	}
	if res.Idle != 1 || exists(t, s, 0) || !exists(t, s, 1) {
		t.Fatalf("result = %+v", res)
	}
}

func TestReapBatchesOf50(t *testing.T) {
	s := newStore(t)
	for i := 0; i < 120; i++ {
		seed(t, s, i, today-40, today-40, 1)
	}
	var sizes []int64
	batchHook = func(n int64) { sizes = append(sizes, n) }
	t.Cleanup(func() { batchHook = nil })
	res, err := s.Reap(t.Context(), today)
	if err != nil {
		t.Fatal(err)
	}
	if res.Unvisited != 120 || res.Statements != 4 { // 50+50+20 for the unvisited rule, one empty probe for the idle rule
		t.Fatalf("result = %+v", res)
	}
	for _, n := range sizes {
		if n > 50 {
			t.Errorf("a statement deleted %d rows", n)
		}
	}
	if c, _ := s.Count(t.Context()); c != 0 {
		t.Fatalf("%d boards left", c)
	}
}

func TestReapCheckpointTruncates(t *testing.T) {
	p := dbPath(t)
	s, err := Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close() //nolint:errcheck // test cleanup
	for i := 0; i < 20; i++ {
		seed(t, s, i, today, today, 1)
	}
	if st, err := os.Stat(p + "-wal"); err != nil || st.Size() == 0 {
		t.Fatalf("wal before: %v %v", st, err)
	}
	res, err := s.Reap(t.Context(), today)
	if err != nil || res.CheckpointBusy {
		t.Fatalf("reap = %+v, %v", res, err)
	}
	if st, err := os.Stat(p + "-wal"); err != nil || st.Size() != 0 {
		t.Fatalf("wal after: %v %v", st, err)
	}
}

func TestReapStopsOnCancelledContext(t *testing.T) {
	s := newStore(t)
	for i := 0; i < 120; i++ {
		seed(t, s, i, today-40, today-40, 1)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	batches := 0
	batchHook = func(int64) { batches++; cancel() }
	t.Cleanup(func() { batchHook = nil })
	if _, err := s.Reap(ctx, today); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
	if batches != 1 {
		t.Fatalf("%d batches ran after cancel", batches)
	}
	if c, _ := s.Count(t.Context()); c != 70 {
		t.Fatalf("%d boards left, want 70", c)
	}
}

type fakeReaper struct {
	mu    sync.Mutex
	calls []int64
}

func (f *fakeReaper) Reap(_ context.Context, day int64) (ReapResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, day)
	return ReapResult{Unvisited: 1}, nil
}

func (f *fakeReaper) n() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func TestHousekeeperRunsOnTick(t *testing.T) {
	f := &fakeReaper{}
	now := time.Unix(3*86400+5, 0)
	h := Housekeeper{Store: f, Every: 10 * time.Millisecond, Now: func() time.Time { return now }, Log: logger.NopPtr()}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { h.Run(ctx); close(done) }()
	deadline := time.After(5 * time.Second)
	for f.n() < 2 {
		select {
		case <-deadline:
			t.Fatal("fewer than two passes")
		case <-time.After(5 * time.Millisecond):
		}
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after cancel")
	}
	for _, d := range f.calls {
		if d != 3 {
			t.Errorf("today = %d, want 3", d)
		}
	}
}

func TestDay(t *testing.T) {
	for sec, want := range map[int64]int64{0: 0, 86399: 0, 86400: 1} {
		if got := Day(time.Unix(sec, 0)); got != want {
			t.Errorf("Day(%d) = %d, want %d", sec, got, want)
		}
	}
}
