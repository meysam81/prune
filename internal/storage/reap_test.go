package storage

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/meysam81/x/sqlite"
	"github.com/rs/zerolog"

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

// A reader holding an old snapshot keeps TRUNCATE from finishing: the pass
// reports it instead of claiming a clean checkpoint.
func TestReapReportsABusyCheckpoint(t *testing.T) {
	p := dbPath(t)
	s, err := Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close() //nolint:errcheck // test cleanup
	seed(t, s, 1, today, today, 1)

	other, err := sqlite.NewDB(t.Context(), p, sqlite.WithJournalMode("wal"), sqlite.WithBusyTimeout(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close() //nolint:errcheck // test cleanup
	tx, err := other.BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback() //nolint:errcheck // test cleanup
	var n int
	if err := tx.QueryRowContext(t.Context(), "SELECT count(*) FROM boards").Scan(&n); err != nil {
		t.Fatal(err)
	}
	// Frames the reader's snapshot does not cover.
	seed(t, s, 2, today, today, 1)
	// Do not wait the full busy timeout for the checkpoint.
	if _, err := s.conn.ExecContext(t.Context(), "PRAGMA busy_timeout = 50"); err != nil {
		t.Fatal(err)
	}
	res, err := s.Reap(t.Context(), today)
	if err != nil {
		t.Fatal(err)
	}
	if !res.CheckpointBusy {
		t.Fatalf("CheckpointBusy = false with a read transaction open: %+v", res)
	}
}

type blockedReaper struct{ entered chan struct{} }

func (r blockedReaper) Reap(ctx context.Context, _ int64) (ReapResult, error) {
	close(r.entered)
	<-ctx.Done()
	return ReapResult{}, ctx.Err()
}

// A pass interrupted by shutdown is not a failure: nothing is logged at error
// level when the context ends.
func TestHousekeeperStopsQuietlyOnCancel(t *testing.T) {
	var buf bytes.Buffer
	log := zerolog.New(&buf)
	reaper := blockedReaper{entered: make(chan struct{})}
	h := Housekeeper{Store: reaper, Every: time.Millisecond, Now: time.Now, Log: &log}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { h.Run(ctx); close(done) }()
	<-reaper.entered // a pass is now blocked in Reap
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after cancel")
	}
	if strings.Contains(buf.String(), "housekeeping failed") {
		t.Fatalf("a shutdown was logged as a failure:\n%s", buf.String())
	}
}

// scriptClock plays back readings of the wall clock and the monotonic clock:
// one reading when Run starts, then one per tick. Now and Mono are called
// together, Now first.
type scriptClock struct {
	mu     sync.Mutex
	i      int
	wall   []time.Time
	mono   []time.Duration
	onLast func()
}

func (c *scriptClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.wall[min(c.i, len(c.wall)-1)]
}

func (c *scriptClock) Mono() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	d := c.mono[min(c.i, len(c.mono)-1)]
	if c.i == len(c.mono)-1 && c.onLast != nil {
		c.onLast()
		c.onLast = nil
	}
	c.i++
	return d
}

// runClockScript runs a housekeeper over the scripted clocks (one reading at
// start, one per tick, mono advancing an hour a tick) and returns the days it
// reaped and its log.
func runClockScript(t *testing.T, wall ...time.Time) (days []int64, logged string) {
	t.Helper()
	mono := make([]time.Duration, len(wall))
	for i := range mono {
		mono[i] = time.Duration(i) * time.Hour
	}
	c := &scriptClock{wall: wall, mono: mono}
	ctx, cancel := context.WithCancel(t.Context())
	c.onLast = cancel
	f := &fakeReaper{}
	var buf bytes.Buffer
	log := zerolog.New(&buf)
	// Long enough that no tick is ready when the cancelled context is
	// checked after the last reading.
	h := Housekeeper{Store: f, Every: 10 * time.Millisecond, Now: c.Now, Mono: c.Mono, Log: &log}
	done := make(chan struct{})
	go func() { h.Run(ctx); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not finish the script")
	}
	if strings.Contains(buf.String(), `"level":"error"`) {
		t.Fatalf("a skipped pass is a warning, not an error:\n%s", buf.String())
	}
	return f.calls, buf.String()
}

var clockT0 = time.Unix(3*86400+5, 0)

const clockJump = 40 * 24 * time.Hour

// A wall clock that moves differently from the monotonic one between two
// passes (stepped by an operator or a bad NTP answer) makes the pass skip: a
// 40-day forward step would otherwise reap every board not used since.
func TestHousekeeperSkipsAPassOnAForwardClockJump(t *testing.T) {
	h := time.Hour
	days, logged := runClockScript(t, clockT0, clockT0.Add(h), clockT0.Add(2*h+clockJump))
	// The normal hourly tick reaps (day 3); the jumped one deletes nothing.
	if len(days) != 1 || days[0] != Day(clockT0) {
		t.Fatalf("reaped days %v, want just [%d]", days, Day(clockT0))
	}
	if n := strings.Count(logged, `"level":"warn"`); n != 1 {
		t.Fatalf("%d warnings, want 1:\n%s", n, logged)
	}
}

// The clock is put right again after the jump: the step back is skipped as
// well, and the pass after it reaps what a normal pass would.
func TestHousekeeperAfterAJumpCorrectedBackReapsNormally(t *testing.T) {
	h := time.Hour
	days, logged := runClockScript(t, clockT0, clockT0.Add(h), clockT0.Add(2*h+clockJump), clockT0.Add(3*h), clockT0.Add(4*h))
	if len(days) != 2 || days[0] != Day(clockT0) || days[1] != Day(clockT0) {
		t.Fatalf("reaped days %v, want [%d %d]", days, Day(clockT0), Day(clockT0))
	}
	if n := strings.Count(logged, `"level":"warn"`); n != 2 {
		t.Fatalf("%d warnings, want 2 (the jump, the step back):\n%s", n, logged)
	}
}

// The limit of the guard: it skips the one pass that straddles the jump and
// then judges the next against the new reading. A jump that persists is
// acted on at the next pass, with the jumped date.
func TestHousekeeperAJumpThatPersistsIsActedOnAtTheNextPass(t *testing.T) {
	h := time.Hour
	days, logged := runClockScript(t, clockT0, clockT0.Add(h), clockT0.Add(2*h+clockJump), clockT0.Add(3*h+clockJump))
	want := []int64{Day(clockT0), Day(clockT0.Add(3*h + clockJump))}
	if len(days) != 2 || days[0] != want[0] || days[1] != want[1] {
		t.Fatalf("reaped days %v, want %v", days, want)
	}
	if n := strings.Count(logged, `"level":"warn"`); n != 1 {
		t.Fatalf("%d warnings, want 1:\n%s", n, logged)
	}
}

func TestHousekeeperSkipsAPassOnABackwardClockStep(t *testing.T) {
	h := time.Hour
	days, logged := runClockScript(t, clockT0, clockT0.Add(h), clockT0.Add(-time.Hour))
	if len(days) != 1 || strings.Count(logged, `"level":"warn"`) != 1 {
		t.Fatalf("reaped %v, log:\n%s", days, logged)
	}
}

// The 5-minute limit: a wall clock 6 minutes off the monotonic one skips the
// pass, one 4 minutes off does not.
func TestHousekeeperClockSkewLimit(t *testing.T) {
	h := time.Hour
	for name, tc := range map[string]struct {
		step time.Duration
		want int
	}{
		"6 minutes forward is skipped":  {6 * time.Minute, 1},
		"6 minutes back is skipped":     {-6 * time.Minute, 1},
		"4 minutes forward is not":      {4 * time.Minute, 2},
		"4 minutes back is not skipped": {-4 * time.Minute, 2},
	} {
		t.Run(name, func(t *testing.T) {
			days, _ := runClockScript(t, clockT0, clockT0.Add(h), clockT0.Add(2*h+tc.step))
			if len(days) != tc.want {
				t.Fatalf("%d passes reaped, want %d", len(days), tc.want)
			}
		})
	}
}

// The production path: Now is the real clock (its time carries a monotonic
// reading, which the guard must strip from the wall reading) and Mono is the
// default. Add keeps the monotonic reading, so only Round(0) separates the
// wall jump from it.
func TestHousekeeperJumpOnTheRealClocks(t *testing.T) {
	var calls atomic.Int64
	var offset atomic.Int64
	ctx, cancel := context.WithCancel(t.Context())
	// Call 0 is the baseline, call 1 the first tick (normal), call 2 the second
	// tick, 40 days ahead; it ends the run.
	now := func() time.Time {
		if calls.Add(1) == 3 {
			offset.Store(int64(clockJump))
			cancel()
		}
		return time.Now().Add(time.Duration(offset.Load()))
	}
	f := &fakeReaper{}
	var buf bytes.Buffer
	log := zerolog.New(&buf)
	h := Housekeeper{Store: f, Every: 20 * time.Millisecond, Now: now, Log: &log}
	done := make(chan struct{})
	go func() { h.Run(ctx); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return")
	}
	if len(f.calls) != 1 {
		t.Fatalf("%d passes reaped, want 1 (the pass after the jump is skipped)", len(f.calls))
	}
	if n := strings.Count(buf.String(), `"level":"warn"`); n != 1 {
		t.Fatalf("%d warnings, want 1:\n%s", n, buf.String())
	}
}

// The default wiring (Mono nil) on the clock of a synctest bubble: hourly
// ticks are normal passes, and a 40-day wall step then makes the next pass
// skip. A monotonic default that did not follow real elapsed time would not
// see the step.
func TestHousekeeperDefaultMonotonicClockSeesAWallStep(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var step atomic.Int64
		now := func() time.Time { return time.Now().Round(0).Add(time.Duration(step.Load())) }
		f := &fakeReaper{}
		log := zerolog.New(io.Discard)
		h := Housekeeper{Store: f, Every: time.Hour, Now: now, Log: &log}
		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan struct{})
		go func() { h.Run(ctx); close(done) }()
		time.Sleep(2*time.Hour + time.Minute)
		synctest.Wait()
		if n := f.n(); n != 2 {
			t.Fatalf("normal passes = %d, want 2", n)
		}
		step.Store(int64(clockJump))
		time.Sleep(time.Hour)
		synctest.Wait()
		if n := f.n(); n != 2 {
			t.Fatalf("a pass reaped after a 40-day wall step: %d passes", n)
		}
		cancel()
		<-done
	})
}
