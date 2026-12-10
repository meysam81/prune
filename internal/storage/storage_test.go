package storage

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func dbPath(t *testing.T) string { return filepath.Join(t.TempDir(), "prune.db") }

func pragma(t *testing.T, db *sql.DB, name string) string {
	t.Helper()
	var v string
	if err := db.QueryRowContext(t.Context(), "PRAGMA "+name).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestOpenAppliesPragmas(t *testing.T) {
	s, err := Open(t.Context(), dbPath(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() }) //nolint:errcheck // test cleanup
	for name, want := range map[string]string{
		"journal_mode": "wal", "busy_timeout": "5000", "synchronous": "2", "journal_size_limit": "67108864",
	} {
		if got := pragma(t, s.conn, name); got != want {
			t.Errorf("%s = %s, want %s", name, got, want)
		}
	}
	if n := s.conn.Stats().MaxOpenConnections; n != 1 {
		t.Errorf("max open connections = %d", n)
	}
}

func TestOpenRefusesWhenReadbackDiffers(t *testing.T) {
	s, err := Open(t.Context(), dbPath(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() }) //nolint:errcheck // test cleanup
	if _, err := s.conn.ExecContext(t.Context(), "PRAGMA synchronous = NORMAL"); err != nil {
		t.Fatal(err)
	}
	err = verifyPragmas(t.Context(), s.conn)
	if err == nil || !strings.Contains(err.Error(), "synchronous") {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(err.Error(), "prune.db") || strings.Contains(err.Error(), os.TempDir()) {
		t.Fatalf("error names the path: %v", err)
	}
}

func TestOpenRefusesBadPath(t *testing.T) {
	ro := t.TempDir()
	if err := os.Chmod(ro, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(ro, 0o700) }) //nolint:errcheck // test cleanup
	for name, path := range map[string]string{
		"missing dir":   filepath.Join(t.TempDir(), "nope", "deeper", "prune.db"),
		"read-only dir": filepath.Join(ro, "prune.db"),
	} {
		s, err := Open(t.Context(), path)
		if err == nil {
			_ = s.Close() //nolint:errcheck // test cleanup
			t.Fatalf("%s: opened", name)
		}
		if err.Error() != "storage: cannot open the database" {
			t.Errorf("%s: err = %q", name, err)
		}
		var oe *OpenError
		if !errors.As(err, &oe) || oe.Step != "open" || oe.Cause == nil {
			t.Errorf("%s: err = %#v", name, err)
		}
		if s != nil {
			t.Errorf("%s: non-nil store with an error", name)
		}
	}
}

func TestOpenFileMode(t *testing.T) {
	old := syscall.Umask(0o022)
	t.Cleanup(func() { syscall.Umask(old) })
	p := dbPath(t)
	s, err := Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		st, err := os.Stat(p + suffix)
		if err != nil {
			t.Fatal(err)
		}
		if st.Mode().Perm() != 0o600 {
			t.Errorf("%q mode = %o", suffix, st.Mode().Perm())
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	existing := filepath.Join(t.TempDir(), "old.db")
	if err := os.WriteFile(existing, nil, 0o644); err != nil { //nolint:gosec // the point of the test
		t.Fatal(err)
	}
	s2, err := Open(t.Context(), existing)
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close() //nolint:errcheck // test cleanup
	if st, err := os.Stat(existing); err != nil || st.Mode().Perm() != 0o644 {
		t.Fatalf("existing file mode changed: %v %v", st.Mode().Perm(), err)
	}
}

func TestOpenClosesPoolOnFailure(t *testing.T) {
	var seen *sql.DB
	origV, origM := verifyFn, migrateFn
	t.Cleanup(func() { verifyFn, migrateFn = origV, origM })

	verifyFn = func(ctx context.Context, db *sql.DB) error { seen = db; return errors.New("boom") }
	_, err := Open(t.Context(), dbPath(t))
	var oe *OpenError
	if !errors.As(err, &oe) || oe.Step != "pragma" || err.Error() != "storage: cannot open the database" {
		t.Fatalf("verify failure: %v", err)
	}
	if seen.PingContext(t.Context()) == nil {
		t.Error("pool left open after a failed read-back")
	}

	verifyFn = origV
	migrateFn = func(db *sql.DB) error { seen = db; return errors.New("boom") }
	_, err = Open(t.Context(), dbPath(t))
	if !errors.As(err, &oe) || oe.Step != "migrate" {
		t.Fatalf("migrate failure: %v", err)
	}
	if seen.PingContext(t.Context()) == nil {
		t.Error("pool left open after a failed migration")
	}
}

func TestMigrationsIdempotent(t *testing.T) {
	p := dbPath(t)
	s, err := Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Create(t.Context(), sample(1, 1), 10); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close() //nolint:errcheck // test cleanup
	if n, err := s.Count(t.Context()); err != nil || n != 1 {
		t.Fatalf("count = %d, %v", n, err)
	}
}

func TestSchemaAhead(t *testing.T) {
	p := dbPath(t)
	s, err := Open(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.conn.ExecContext(t.Context(), "UPDATE schema_migrations SET version = 99"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(t.Context(), p)
	if !errors.Is(err, ErrSchemaAhead) {
		t.Fatalf("err = %v", err)
	}
	if s == nil {
		t.Fatal("no usable store with ErrSchemaAhead")
	}
	defer s.Close() //nolint:errcheck // test cleanup
	if _, err := s.Count(t.Context()); err != nil {
		t.Fatalf("count on a schema-ahead store: %v", err)
	}
}
