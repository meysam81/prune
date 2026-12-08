package storage

import (
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"

	"github.com/golang-migrate/migrate/v4"
	"github.com/golang-migrate/migrate/v4/database"
	"github.com/golang-migrate/migrate/v4/database/sqlite"
	"github.com/golang-migrate/migrate/v4/source"
	"github.com/golang-migrate/migrate/v4/source/iofs"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

func newMigrateFrom(sqlDB *sql.DB, fsys fs.FS, dir string) (*migrate.Migrate, source.Driver, error) {
	src, err := iofs.New(fsys, dir)
	if err != nil {
		return nil, nil, fmt.Errorf("migration source: %w", err)
	}
	drv, err := sqlite.WithInstance(sqlDB, &sqlite.Config{})
	if err != nil {
		return nil, nil, fmt.Errorf("migration driver: %w", err)
	}
	m, err := migrate.NewWithInstance("iofs", src, "sqlite", drv)
	if err != nil {
		return nil, nil, fmt.Errorf("migrator: %w", err)
	}
	return m, src, nil
}

// ErrSchemaAhead: the database was migrated by a newer binary (this one is a
// rollback). Migrations are expand-only, so the schema still serves this
// binary; the caller logs it and carries on.
var ErrSchemaAhead = errors.New("database schema is newer than this binary")

// Migrate brings the schema to the latest version.
func Migrate(sqlDB *sql.DB) error { return migrateFrom(sqlDB, migrationsFS, "migrations") }

// migrateFrom applies the migrations under dir of fsys.
func migrateFrom(sqlDB *sql.DB, fsys fs.FS, dir string) error {
	m, src, err := newMigrateFrom(sqlDB, fsys, dir)
	if err != nil {
		return err
	}
	latest, err := latestVersion(src)
	if err != nil {
		return err
	}
	if v, dirty, err := m.Version(); err == nil && !dirty && v > latest {
		return fmt.Errorf("%w: database at %d, binary knows %d", ErrSchemaAhead, v, latest)
	}
	if err := m.Up(); err != nil && !errors.Is(err, migrate.ErrNoChange) {
		return errors.Join(fmt.Errorf("migrate up: %w", err), unmarkFailed(m, src))
	}
	return nil
}

// unmarkFailed puts the recorded version back to the last migration that
// finished. The library marks a version dirty before it runs the file and
// leaves the mark when the file fails; the previous release refuses to start
// on a dirty database, so a failed upgrade could not be rolled back. Every
// file runs in one transaction, so a failed one changed nothing.
func unmarkFailed(m *migrate.Migrate, src source.Driver) error {
	v, dirty, err := m.Version()
	if err != nil || !dirty {
		return nil //nolint:nilerr // no version recorded: nothing was marked
	}
	last := database.NilVersion
	switch prev, err := src.Prev(v); {
	case err == nil:
		last = int(prev) //nolint:gosec // a migration number
	case !errors.Is(err, fs.ErrNotExist):
		return fmt.Errorf("migration before %d: %w", v, err)
	}
	if err := m.Force(last); err != nil {
		return fmt.Errorf("unmark failed migration %d: %w", v, err)
	}
	return nil
}

// latestVersion is the newest migration in src.
func latestVersion(src source.Driver) (uint, error) {
	v, err := src.First()
	if err != nil {
		return 0, fmt.Errorf("first migration: %w", err)
	}
	for {
		next, err := src.Next(v)
		if errors.Is(err, fs.ErrNotExist) {
			return v, nil
		}
		if err != nil {
			return 0, fmt.Errorf("next migration: %w", err)
		}
		v = next
	}
}
