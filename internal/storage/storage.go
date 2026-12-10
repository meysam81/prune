// Package storage owns prune's SQLite database: opening it as the spec asks,
// the migrations, the signed-board store and the housekeeping.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"time"

	"github.com/meysam81/x/sqlite"

	"github.com/meysam81/prune/internal/db"
)

// Step names where Open failed. It is the only detail a failure carries: the
// driver's own errors embed the database path.
const (
	stepOpen    = "open"
	stepPragma  = "pragma"
	stepMigrate = "migrate"
)

// OpenError is every failure of Open except a schema newer than the binary.
// Its text is fixed so it can never contain the database path. Cause is the
// underlying error for the operator's own log (it can name the path): never
// put it in a response or in Error().
type OpenError struct {
	Step  string
	Cause error
}

func (*OpenError) Error() string { return "storage: cannot open the database" }

// Store is the SQLite-backed board store. It satisfies board.Store.
type Store struct {
	conn *sql.DB
	q    *db.Queries
}

// Seams for the tests of Open's failure paths.
var (
	verifyFn  = verifyPragmas
	migrateFn = Migrate
)

const journalSizeLimit = 64 << 20

// Open opens (creating it, mode 0600, when missing) and migrates the database
// at path: WAL, busy timeout 5 s, synchronous FULL, immediate transactions,
// one connection that is never recycled. A failure is an *OpenError with the
// step that failed. A schema newer than the binary returns a usable *Store
// together with an error wrapping ErrSchemaAhead; callers test errors.Is first.
func Open(ctx context.Context, path string) (*Store, error) {
	if err := createPrivate(path); err != nil {
		return nil, &OpenError{Step: stepOpen, Cause: err}
	}
	conn, err := sqlite.NewDB(ctx, path,
		sqlite.WithJournalMode("wal"),
		sqlite.WithBusyTimeout(5*time.Second),
		sqlite.WithSynchronous("full"),
		sqlite.WithTxLock("immediate"),
		sqlite.WithConnMaxOpen(1),
		sqlite.WithConnMaxLifetime(0),
		sqlite.WithConnMaxIdleTime(0),
	)
	if err != nil {
		// x/sqlite's error embeds the path: it stays in Cause, out of Error().
		return nil, &OpenError{Step: stepOpen, Cause: err}
	}
	fail := func(step string, cause error) (*Store, error) {
		conn.Close() //nolint:errcheck,gosec // the step is the one error reported
		return nil, &OpenError{Step: step, Cause: cause}
	}
	if err := verifyFn(ctx, conn); err != nil {
		return fail(stepPragma, err)
	}
	if _, err := conn.ExecContext(ctx, fmt.Sprintf("PRAGMA journal_size_limit = %d", journalSizeLimit)); err != nil {
		return fail(stepPragma, err)
	}
	s := &Store{conn: conn, q: db.New(conn)}
	if err := migrateFn(conn); err != nil {
		if errors.Is(err, ErrSchemaAhead) {
			return s, ErrSchemaAhead
		}
		return fail(stepMigrate, err)
	}
	return s, nil
}

// createPrivate creates a missing database file with mode 0600 so sqlite's
// -wal and -shm inherit it. An existing file is left alone, never chmod'ed.
func createPrivate(path string) error {
	if _, err := os.Stat(path); err == nil {
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // the operator's configured path
	if errors.Is(err, fs.ErrExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return f.Close()
}

// verifyPragmas reads back what Open asked for. The error names the pragma
// and the value found, never the path.
func verifyPragmas(ctx context.Context, conn *sql.DB) error {
	for _, p := range []struct{ name, want string }{
		{"journal_mode", "wal"}, {"busy_timeout", "5000"}, {"synchronous", "2"},
	} {
		var got string
		if err := conn.QueryRowContext(ctx, "PRAGMA "+p.name).Scan(&got); err != nil {
			return fmt.Errorf("storage: read PRAGMA %s", p.name)
		}
		if got != p.want {
			return fmt.Errorf("storage: PRAGMA %s is %q, want %q", p.name, got, p.want)
		}
	}
	return nil
}

// Close closes the pool.
func (s *Store) Close() error { return s.conn.Close() }
