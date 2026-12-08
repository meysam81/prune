package storage

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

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
