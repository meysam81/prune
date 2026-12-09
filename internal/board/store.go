package board

import (
	"context"
	"errors"
)

// Sentinels a Store returns; callers test them with errors.Is.
var (
	ErrNotFound = errors.New("board: not found")
	ErrExists   = errors.New("board: already exists")
	ErrFull     = errors.New("board: full")
)

// Header is what a signature check and a conditional GET need from a stored
// board. Nonce is the stored envelope's nonce: with Ver it is the validator
// of GET /board, and it is read without touching ct.
type Header struct {
	PublicKey   []byte
	Ver         int64
	Nonce       []byte
	LastSeenDay int64
}

// Record is a board's stored envelope: the server never looks inside Ct.
type Record struct {
	Ver   int64
	Nonce []byte
	Ct    []byte
}

// NewRecord is a board to create. Day is the UTC day number (unix seconds /
// 86400) written as both created_day and last_seen_day.
type NewRecord struct {
	ID        ID
	PublicKey []byte
	Record
	Day int64
}

// Store is the persistence the board handlers need; internal/storage
// satisfies it.
type Store interface {
	// Header returns the key, version, nonce and last-seen day. ErrNotFound.
	Header(ctx context.Context, id ID) (Header, error)
	// Read returns a copy of the record; the connection is released on return.
	// ErrNotFound.
	Read(ctx context.Context, id ID) (Record, error)
	// Create counts and inserts in one transaction. ErrExists, ErrFull.
	Create(ctx context.Context, n NewRecord, maxBoards int) error
	// Update is a compare-and-swap on baseVer; false means it lost. It also
	// moves last_seen_day forward to day.
	Update(ctx context.Context, id ID, baseVer int64, r Record, day int64) (bool, error)
	// Touch only moves last_seen_day forward.
	Touch(ctx context.Context, id ID, day int64) error
	// Delete reports whether a board was removed.
	Delete(ctx context.Context, id ID) (bool, error)
	// Count is the number of boards.
	Count(ctx context.Context) (int, error)
}
