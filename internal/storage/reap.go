package storage

import (
	"context"
	"fmt"
	"time"

	"github.com/meysam81/prune/internal/logger"
)

const (
	// unvisitedDays: a board created this long ago and never used on a later
	// day goes, whatever its version.
	unvisitedDays = 30
	// idleDays: a board not seen for this long goes.
	idleDays = 365
	// reapBatch is the LIMIT inside the two reap queries.
	reapBatch = 50
)

// batchHook, set by tests, sees the rows each batch statement deleted.
var batchHook func(deleted int64)

// ReapResult counts one housekeeping pass.
type ReapResult struct {
	Unvisited, Idle, Statements int
	CheckpointBusy              bool
}

// Day is the UTC day number: unix seconds / 86400.
func Day(t time.Time) int64 { return t.UTC().Unix() / 86400 }

// Reap deletes boards in batches of 50 per statement (never one long write
// lock), then truncates the WAL. A cancelled ctx stops it between batches.
func (s *Store) Reap(ctx context.Context, today int64) (ReapResult, error) {
	var res ReapResult
	rules := []struct {
		run    func(context.Context, int64) (int64, error)
		cutoff int64
		count  *int
	}{
		{s.q.ReapUnvisited, today - unvisitedDays, &res.Unvisited},
		{s.q.ReapIdle, today - idleDays, &res.Idle},
	}
	for _, r := range rules {
		for {
			if err := ctx.Err(); err != nil {
				return res, err
			}
			n, err := r.run(ctx, r.cutoff)
			if err != nil {
				return res, fmt.Errorf("storage: reap: %w", err)
			}
			res.Statements++
			*r.count += int(n)
			if batchHook != nil {
				batchHook(n)
			}
			if n < reapBatch {
				break
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return res, err
	}
	// Ceiling: TRUNCATE waits for readers, and the pool's one connection waits
	// with it, up to the 5 s busy timeout, while another process (the hourly
	// backup) holds a read transaction. A request can therefore wait up to
	// 5 s, at most once per housekeeping pass and only while an outside reader
	// is active. Accepted, not redesigned.
	var busy, logFrames, checkpointed int
	if err := s.conn.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logFrames, &checkpointed); err != nil {
		return res, fmt.Errorf("storage: checkpoint: %w", err)
	}
	res.CheckpointBusy = busy == 1
	return res, nil
}

// Housekeeper runs Store.Reap every Every, the first pass after Every. Start
// it with wg.Go; Run returns when ctx ends.
type Housekeeper struct {
	Store interface {
		Reap(context.Context, int64) (ReapResult, error)
	}
	Every time.Duration
	Now   func() time.Time
	Log   *logger.Logger
}

// Run blocks until ctx ends.
func (h Housekeeper) Run(ctx context.Context) {
	now := h.Now
	if now == nil {
		now = time.Now
	}
	log := h.Log
	if log == nil {
		log = logger.NopPtr()
	}
	tick := time.NewTicker(h.Every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		res, err := h.Store.Reap(ctx, Day(now()))
		switch {
		case ctx.Err() != nil:
			return
		case err != nil:
			log.Error().Msg("housekeeping failed")
		default:
			log.Info().Int("unvisited", res.Unvisited).Int("idle", res.Idle).
				Int("statements", res.Statements).Bool("checkpoint_busy", res.CheckpointBusy).Msg("housekeeping")
		}
	}
}
