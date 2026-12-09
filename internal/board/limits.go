package board

import "time"

// Spec 7.2, every value in one place.
const (
	// MaxCt is the envelope ciphertext cap: 512 KiB of plaintext plus the
	// 16-byte tag.
	MaxCt = 512<<10 + 16
	// MinCt is the shortest ciphertext: the tag alone.
	MinCt = 16
	// MaxPutBody caps PUT /board; MaxOtherBody every other route.
	MaxPutBody   = 768 << 10
	MaxOtherBody = 16 << 10
	// BodyReadTimeout is how long a body may take to arrive.
	BodyReadTimeout = 20 * time.Second
	// UploadsInstance and UploadsPerIP bound PUT bodies still arriving: an
	// upload holds no transfer slot until its body is in (spec 7.2).
	UploadsInstance = 64
	UploadsPerIP    = 2
	// TransfersInstance and TransfersPerIP bound board transfers in flight.
	TransfersInstance = 8
	TransfersPerIP    = 2
	// CommittedPerHour is the ciphertext one board may commit per hour.
	CommittedPerHour = 64 << 20
	// CreatesPerIPPerHour and ChallengesPerMinute are the per-IP limits.
	CreatesPerIPPerHour = 5
	ChallengesPerMinute = 30
	// MaxVer is the largest envelope version: 2^53 - 1.
	MaxVer = 1<<53 - 1
	// NonceLen is the envelope nonce length in bytes.
	NonceLen = 12

	maxLimiterKeys = 50_000
	// committedSlack is added to MaxBoards for the per-board window.
	committedSlack = 16
)
