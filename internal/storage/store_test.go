package storage

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	xsqlite "github.com/meysam81/x/sqlite"

	"github.com/meysam81/prune/internal/board"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.Context(), dbPath(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() }) //nolint:errcheck // test cleanup
	return s
}

func id(n byte) board.ID {
	var i board.ID
	i[0] = n
	return i
}

// sample is a creatable board: ver 1 unless the caller changes it.
func sample(n byte, day int64) board.NewRecord {
	return board.NewRecord{
		ID:        id(n),
		PublicKey: bytes.Repeat([]byte{n}, 32),
		Record:    board.Record{Ver: 1, Nonce: bytes.Repeat([]byte{1}, 12), Ct: bytes.Repeat([]byte{1}, 32)},
		Day:       day,
	}
}

func TestCreateThenReadWritesDays(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 20000), 10); err != nil {
		t.Fatal(err)
	}
	h, err := s.Header(t.Context(), id(1))
	if err != nil {
		t.Fatal(err)
	}
	if h.Ver != 1 || h.LastSeenDay != 20000 || !bytes.Equal(h.PublicKey, bytes.Repeat([]byte{1}, 32)) {
		t.Fatalf("header = %+v", h)
	}
	if !bytes.Equal(h.Nonce, sample(1, 20000).Nonce) {
		t.Fatalf("header nonce after Create = %x", h.Nonce)
	}
	r, err := s.Read(t.Context(), id(1))
	if err != nil || r.Ver != 1 || len(r.Nonce) != 12 || len(r.Ct) != 32 {
		t.Fatalf("record = %+v, %v", r, err)
	}
}

func TestCreateExists(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	if err := s.Create(t.Context(), sample(1, 1), 10); !errors.Is(err, board.ErrExists) {
		t.Fatalf("err = %v", err)
	}
}

func TestCreateFull(t *testing.T) {
	s := newStore(t)
	for n := byte(1); n <= 2; n++ {
		if err := s.Create(t.Context(), sample(n, 1), 2); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Create(t.Context(), sample(3, 1), 2); !errors.Is(err, board.ErrFull) {
		t.Fatalf("err = %v", err)
	}
	if n, err := s.Count(t.Context()); err != nil || n != 2 {
		t.Fatalf("count = %d, %v", n, err)
	}
}

func upd(ver byte) board.Record {
	return board.Record{Ver: int64(ver), Nonce: bytes.Repeat([]byte{ver}, 12), Ct: bytes.Repeat([]byte{ver}, 32)}
}

func TestUpdateCompareAndSwap(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	ok, err := s.Update(t.Context(), id(1), 1, upd(2), 5)
	if err != nil || !ok {
		t.Fatalf("first update = %v, %v", ok, err)
	}
	ok, err = s.Update(t.Context(), id(1), 1, upd(2), 5)
	if err != nil || ok {
		t.Fatalf("stale update = %v, %v", ok, err)
	}
	r, _ := s.Read(t.Context(), id(1))
	h, _ := s.Header(t.Context(), id(1))
	if r.Ver != 2 || r.Ct[0] != 2 || h.LastSeenDay != 5 {
		t.Fatalf("record = %+v header = %+v", r, h)
	}
	if h.Ver != 2 || !bytes.Equal(h.Nonce, upd(2).Nonce) {
		t.Fatalf("header nonce after Update = %x (ver %d)", h.Nonce, h.Ver)
	}
}

func TestUpdateOneStatement(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	wins := 0
	for i := byte(0); i < 2; i++ {
		wg.Go(func() {
			ok, err := s.Update(t.Context(), id(1), 1, upd(2), 1)
			if err != nil {
				t.Error(err)
			}
			if ok {
				mu.Lock()
				wins++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("%d winners", wins)
	}
}

func TestTouchOnlyForward(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 10), 10); err != nil {
		t.Fatal(err)
	}
	for _, day := range []int64{5, 12} {
		if err := s.Touch(t.Context(), id(1), day); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Touch(t.Context(), id(1), 11); err != nil {
		t.Fatal(err)
	}
	if h, _ := s.Header(t.Context(), id(1)); h.LastSeenDay != 12 {
		t.Fatalf("last seen = %d", h.LastSeenDay)
	}
}

func TestDeleteAndNotFound(t *testing.T) {
	s := newStore(t)
	if _, err := s.Header(t.Context(), id(1)); !errors.Is(err, board.ErrNotFound) {
		t.Fatalf("header err = %v", err)
	}
	if _, err := s.Read(t.Context(), id(1)); !errors.Is(err, board.ErrNotFound) {
		t.Fatalf("read err = %v", err)
	}
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.Delete(t.Context(), id(1)); err != nil || !ok {
		t.Fatalf("delete = %v, %v", ok, err)
	}
	if ok, err := s.Delete(t.Context(), id(1)); err != nil || ok {
		t.Fatalf("second delete = %v, %v", ok, err)
	}
}

func TestCtIsLast(t *testing.T) {
	s := newStore(t)
	rows, err := s.conn.QueryContext(t.Context(), "PRAGMA table_info(boards)")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close() //nolint:errcheck // test
	var cols []string
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var dflt any
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols = append(cols, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(cols, ","); got != "id,public_key,ver,created_day,last_seen_day,nonce,ct" {
		t.Fatalf("columns = %s", got)
	}
}

func TestReadCopiesAndReleases(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Read(t.Context(), id(1)); err != nil {
		t.Fatal(err)
	}
	if n := s.conn.Stats().InUse; n != 0 {
		t.Fatalf("connections in use after Read: %d", n)
	}
	if _, err := s.Read(t.Context(), id(9)); !errors.Is(err, board.ErrNotFound) {
		t.Fatal(err)
	}
	if n := s.conn.Stats().InUse; n != 0 {
		t.Fatalf("connections in use after a missed Read: %d", n)
	}
}

// S-03: _txlock=immediate makes a read-only transaction take the write lock
// under cgo, so none is used.
func TestNoReadOnlyTransactions(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	needle := "ReadOnly" + ": true"
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), needle) {
			t.Errorf("%s uses a read-only transaction", f)
		}
	}
}

// S-02: mixed operations on one connection never surface "database is locked".
func TestConcurrentMixedOperations(t *testing.T) {
	s := newStore(t)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Go(func() {
			for i := 0; i < 200; i++ {
				n := byte((g*7 + i) % 20)
				var err error
				switch i % 5 {
				case 0:
					err = s.Create(t.Context(), sample(n, 1), 1000)
				case 1:
					_, err = s.Update(t.Context(), id(n), 1, upd(2), 2)
				case 2:
					_, err = s.Read(t.Context(), id(n))
				case 3:
					err = s.Touch(t.Context(), id(n), 3)
				case 4:
					_, err = s.Delete(t.Context(), id(n))
				}
				if err != nil && !errors.Is(err, board.ErrExists) && !errors.Is(err, board.ErrNotFound) && !errors.Is(err, board.ErrFull) {
					t.Errorf("op %d: %v", i%5, err)
					return
				}
			}
		})
	}
	wg.Wait()
}

// Review focus 1: a read while the same board is rewritten is one whole record.
func TestNoTornRead(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Go(func() {
		defer close(done)
		for v := 1; v < 250; v++ {
			if ok, err := s.Update(t.Context(), id(1), int64(v), upd(byte(v+1)), 1); err != nil || !ok {
				t.Errorf("update %d = %v, %v", v, ok, err)
				return
			}
		}
	})
	wg.Go(func() {
		for {
			select {
			case <-done:
				return
			default:
			}
			r, err := s.Read(t.Context(), id(1))
			if err != nil {
				t.Error(err)
				return
			}
			if r.Ver != 1 && (r.Ct[0] != byte(r.Ver) || r.Nonce[0] != byte(r.Ver)) {
				t.Errorf("torn read: ver %d nonce %d ct %d", r.Ver, r.Nonce[0], r.Ct[0])
				return
			}
		}
	})
	wg.Wait()
}

// The compare-and-swap also refuses a version that does not move forward.
func TestUpdateRefusesNonIncreasingVersion(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 7), 10); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.Update(t.Context(), id(1), 1, upd(9), 7); err != nil || !ok {
		t.Fatal(ok, err)
	}
	before, _ := s.Read(t.Context(), id(1))
	for _, ver := range []byte{9, 3} {
		ok, err := s.Update(t.Context(), id(1), 9, upd(ver), 20)
		if err != nil || ok {
			t.Fatalf("update to ver %d = %v, %v", ver, ok, err)
		}
	}
	after, _ := s.Read(t.Context(), id(1))
	h, _ := s.Header(t.Context(), id(1))
	if after.Ver != before.Ver || !bytes.Equal(after.Nonce, before.Nonce) || !bytes.Equal(after.Ct, before.Ct) || h.LastSeenDay != 7 {
		t.Fatalf("row changed: %+v -> %+v, last seen %d", before, after, h.LastSeenDay)
	}
}

// last_seen_day only moves forward, also through Update.
func TestUpdateKeepsLaterLastSeenDay(t *testing.T) {
	s := newStore(t)
	if err := s.Create(t.Context(), sample(1, 50), 10); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.Update(t.Context(), id(1), 1, upd(2), 40); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if h, _ := s.Header(t.Context(), id(1)); h.LastSeenDay != 50 {
		t.Fatalf("last seen = %d, want 50", h.LastSeenDay)
	}
}

// Transactions begin IMMEDIATE: with one open on the store, a write from a
// second connection to the same file is refused as busy.
func TestPoolBeginsImmediateTransactions(t *testing.T) {
	p := dbPath(t)
	s, err := Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() }) //nolint:errcheck // test cleanup
	tx, err := s.conn.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback() //nolint:errcheck // test cleanup
	other, err := xsqlite.NewDB(t.Context(), p, xsqlite.WithBusyTimeout(50*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close() //nolint:errcheck // test cleanup
	_, err = other.ExecContext(t.Context(), "UPDATE boards SET ver = ver WHERE 0")
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "lock") && !strings.Contains(strings.ToLower(err.Error()), "busy") {
		t.Fatalf("a second connection wrote while a transaction was open: %v", err)
	}
}

func openPools(t *testing.T, p string, n int) []*Store {
	t.Helper()
	out := make([]*Store, n)
	for i := range out {
		s, err := Open(t.Context(), p)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Close() }) //nolint:errcheck // test cleanup
		out[i] = s
	}
	return out
}

// Four pools (four SQLite connections, like several processes) race a
// compare-and-swap on one baseVer: one winner a round, the version only grows.
// 30 rounds x 8 racers keeps it fast under -race.
func TestCASAcrossConnections(t *testing.T) {
	stores := openPools(t, dbPath(t), 4)
	if err := stores[0].Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	base := int64(1)
	for round := 0; round < 30; round++ {
		var wins, winnerVer atomic.Int64
		var wg sync.WaitGroup
		for g := 0; g < 8; g++ {
			wg.Go(func() {
				ver := base + 1 + int64(g)
				r := board.Record{Ver: ver, Nonce: bytes.Repeat([]byte{byte(ver)}, 12), Ct: bytes.Repeat([]byte{byte(ver)}, 40)}
				ok, err := stores[g%4].Update(t.Context(), id(1), base, r, 2)
				if err != nil {
					t.Errorf("round %d: %v", round, err)
					return
				}
				if ok {
					wins.Add(1)
					winnerVer.Store(ver)
				}
			})
		}
		wg.Wait()
		if wins.Load() != 1 {
			t.Fatalf("round %d: %d winners", round, wins.Load())
		}
		rec, err := stores[0].Read(t.Context(), id(1))
		if err != nil || rec.Ver != winnerVer.Load() || rec.Ct[0] != byte(rec.Ver) || rec.Nonce[0] != byte(rec.Ver) {
			t.Fatalf("round %d: ver %d, err %v, winner %d", round, rec.Ver, err, winnerVer.Load())
		}
		if rec.Ver <= base {
			t.Fatalf("version went %d -> %d", base, rec.Ver)
		}
		base = rec.Ver
	}
}

// 32 creators over four pools at a limit of 10 leave exactly 10 boards.
func TestCreateLimitAcrossConnections(t *testing.T) {
	stores := openPools(t, dbPath(t), 4)
	const limit = 10
	var ok, full atomic.Int64
	var wg sync.WaitGroup
	for g := 0; g < 32; g++ {
		wg.Go(func() {
			err := stores[g%4].Create(t.Context(), sample(byte(g+1), 1), limit)
			switch {
			case err == nil:
				ok.Add(1)
			case errors.Is(err, board.ErrFull):
				full.Add(1)
			default:
				t.Errorf("create: %v", err)
			}
		})
	}
	wg.Wait()
	n, err := stores[0].Count(t.Context())
	if err != nil || n != limit || ok.Load() != limit || full.Load() != 32-limit {
		t.Fatalf("count %d (%v), ok %d, full %d", n, err, ok.Load(), full.Load())
	}
}
