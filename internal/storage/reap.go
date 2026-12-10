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
	// Mono reads a monotonic clock as the time elapsed since some fixed
	// moment. Nil: the time since Run started. A test sets it to move the wall
	// clock (Now) and this one apart.
	Mono func() time.Duration
	Log  *logger.Logger
}

// maxClockSkew is how far the wall clock may move from the monotonic one
// between two passes before a pass is skipped. NTP slews and leap smears stay
// within seconds; an operator's step or a wrong time source is far beyond it.
// The limit: the guard skips the one pass that straddles a jump and then
// judges the next against the new reading, so a clock that jumps and stays
// there is acted on at the next pass.
const maxClockSkew = 5 * time.Minute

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
	mono := h.Mono
	if mono == nil {
		start := time.Now()
		mono = func() time.Duration { return time.Since(start) }
	}
	// The baseline is the start of Run, so the first pass is judged too.
	// Round(0) drops the monotonic reading: a real clock step moves only the
	// wall clock, and Sub would otherwise compare monotonic readings and never
	// see it.
	prevWall, prevMono := now().Round(0), mono()
	tick := time.NewTicker(h.Every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		// A day derived from a wall clock that jumped would reap boards that
		// are in use (spec 9): skip the pass, and judge the next one against
		// this reading.
		// Round(0) drops the monotonic reading: a real clock step moves only the
		// wall clock, and Sub would otherwise compare monotonic readings and never
		// see it.
		wall, m := now().Round(0), mono()
		skew := wall.Sub(prevWall) - (m - prevMono)
		prevWall, prevMono = wall, m
		if skew > maxClockSkew || skew < -maxClockSkew {
			log.Warn().Dur("skew", skew).Msg("housekeeping skipped: the wall clock moved differently from the monotonic clock")
			continue
		}
		res, err := h.Store.Reap(ctx, Day(wall))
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
