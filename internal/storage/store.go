package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/meysam81/x/sqlite"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/db"
)

var _ board.Store = (*Store)(nil)

func notFound(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return board.ErrNotFound
	}
	return err
}

// Header returns the key, version and last-seen day of a board.
func (s *Store) Header(ctx context.Context, id board.ID) (board.Header, error) {
	r, err := s.q.GetHeader(ctx, id[:])
	if err != nil {
		return board.Header{}, notFound(fmt.Errorf("storage: header: %w", err))
	}
	return board.Header{PublicKey: r.PublicKey, Ver: r.Ver, Nonce: r.Nonce, LastSeenDay: r.LastSeenDay}, nil
}

// Read returns a copy of the stored record. Scan finishes and the connection
// is back in the pool before the caller writes the response.
func (s *Store) Read(ctx context.Context, id board.ID) (board.Record, error) {
	r, err := s.q.GetRecord(ctx, id[:])
	if err != nil {
		return board.Record{}, notFound(fmt.Errorf("storage: read: %w", err))
	}
	return board.Record{Ver: r.Ver, Nonce: r.Nonce, Ct: r.Ct}, nil
}

// Create counts the boards and inserts one in a single (immediate) transaction.
func (s *Store) Create(ctx context.Context, n board.NewRecord, maxBoards int) error {
	tx, err := s.conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: create: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	q := db.New(tx)
	count, err := q.CountBoards(ctx)
	if err != nil {
		return fmt.Errorf("storage: create: %w", err)
	}
	if count >= int64(maxBoards) {
		return board.ErrFull
	}
	err = q.InsertBoard(ctx, db.InsertBoardParams{
		ID: n.ID[:], PublicKey: n.PublicKey, Ver: n.Ver, Day: n.Day, Nonce: n.Nonce, Ct: n.Ct,
	})
	if err != nil {
		if sqlite.IsUniqueViolation(err) {
			return board.ErrExists
		}
		return fmt.Errorf("storage: create: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: create: %w", err)
	}
	return nil
}

// Update is the compare-and-swap: one UPDATE ... WHERE id = ? AND ver = ?.
func (s *Store) Update(ctx context.Context, id board.ID, baseVer int64, r board.Record, day int64) (bool, error) {
	rows, err := s.q.UpdateBoard(ctx, db.UpdateBoardParams{
		NewVer: r.Ver, Nonce: r.Nonce, Ct: r.Ct, Day: day, ID: id[:], BaseVer: baseVer,
	})
	if err != nil {
		return false, fmt.Errorf("storage: update: %w", err)
	}
	return rows == 1, nil
}

// Touch moves last_seen_day forward, never back.
func (s *Store) Touch(ctx context.Context, id board.ID, day int64) error {
	if err := s.q.TouchBoard(ctx, db.TouchBoardParams{Day: day, ID: id[:]}); err != nil {
		return fmt.Errorf("storage: touch: %w", err)
	}
	return nil
}

// Delete removes a board and reports whether there was one.
func (s *Store) Delete(ctx context.Context, id board.ID) (bool, error) {
	n, err := s.q.DeleteBoard(ctx, id[:])
	if err != nil {
		return false, fmt.Errorf("storage: delete: %w", err)
	}
	return n == 1, nil
}

// Count is the number of boards.
func (s *Store) Count(ctx context.Context) (int, error) {
	n, err := s.q.CountBoards(ctx)
	if err != nil {
		return 0, fmt.Errorf("storage: count: %w", err)
	}
	return int(n), nil
}
