package board_test

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/httperr"
)

// The spec's numbers, written out: a changed constant must fail here rather
// than be followed by the tests that import it.
func TestSpecLiteralLimits(t *testing.T) {
	for name, got := range map[string][2]int64{
		"MaxCt (512 KiB + 16)":      {board.MaxCt, 524304},
		"MaxPutBody (768 KiB)":      {board.MaxPutBody, 786432},
		"MaxOtherBody (16 KiB)":     {board.MaxOtherBody, 16384},
		"CommittedPerHour (64 MiB)": {board.CommittedPerHour, 67108864},
		"TransfersInstance":         {board.TransfersInstance, 8},
		"TransfersPerIP":            {board.TransfersPerIP, 2},
		"CreatesPerIPPerHour":       {board.CreatesPerIPPerHour, 5},
		"ChallengesPerMinute":       {board.ChallengesPerMinute, 30},
		"MaxVer (2^53 - 1)":         {board.MaxVer, 9007199254740991},
		"BodyReadTimeout (20 s)":    {int64(board.BodyReadTimeout), int64(20 * time.Second)},
		"MaxClockSkew (120 s)":      {int64(board.MaxClockSkew), int64(120 * time.Second)},
		"UploadsInstance":           {board.UploadsInstance, 64},
		"UploadsPerIP":              {board.UploadsPerIP, 2},
		"MinCt (the 16-byte tag)":   {board.MinCt, 16},
		"NonceLen (96 bits)":        {board.NonceLen, 12},
	} {
		if got[0] != got[1] {
			t.Errorf("%s = %d, want %d", name, got[0], got[1])
		}
	}
}

func TestCiphertextCapInBytes(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	if rec := d.put(putBody(t, 1, 2, 524304, 2, ""), false); rec.Code != 200 {
		t.Fatalf("524304 bytes: %d", rec.Code)
	}
	wantErr(t, d.put(putBody(t, 2, 3, 524305, 3, ""), false), 413, httperr.CodeTooLarge)
	// One character past the longest valid encoding is already too large,
	// although no byte string encodes to that length.
	one := []byte(`{"baseVer":2,"envelope":{"v":1,"ver":3,"n":"AAAAAAAAAAAAAAAA","ct":"` + strings.Repeat("A", 699073) + `"}}`)
	wantErr(t, d.put(one, false), 413, httperr.CodeTooLarge)
	atCap := []byte(`{"baseVer":2,"envelope":{"v":1,"ver":3,"n":"AAAAAAAAAAAAAAAA","ct":"` + strings.Repeat("A", 699072) + `"}}`)
	if rec := d.put(atCap, false); rec.Code != 200 {
		t.Fatalf("699072 characters: %d %s", rec.Code, rec.Body)
	}
}

func TestCommittedBudgetInBytes(t *testing.T) {
	// Exactly 64 MiB: a commit that fills it is allowed, the next is refused.
	d := newDirect(t)
	d.seed(1, 1)
	board.ChargeCommitted(d.h, kit().ID, 67108864-64)
	if rec := d.put(putBody(t, 1, 2, 64, 2, ""), false); rec.Code != 200 {
		t.Fatalf("filling the budget: %d", rec.Code)
	}
	wantErr(t, d.put(putBody(t, 2, 3, 64, 3, ""), false), 429, httperr.CodeRateLimited)

	// The amount charged is the ciphertext length, no more.
	d2 := newDirect(t)
	d2.seed(1, 1)
	board.ChargeCommitted(d2.h, kit().ID, 67108864-65)
	for ver := int64(2); ver <= 3; ver++ {
		if rec := d2.put(putBody(t, ver-1, ver, 64, byte(ver), ""), false); rec.Code != 200 {
			t.Fatalf("ver %d: %d (charged more than the ciphertext?)", ver, rec.Code)
		}
	}
	wantErr(t, d2.put(putBody(t, 3, 4, 64, 4, ""), false), 429, httperr.CodeRateLimited)
}

func TestCreateIsCharged(t *testing.T) {
	svc := newAltcha(t)
	d := newDirect(t, withAltcha(svc))
	if rec := d.put(putBody(t, 0, 1, 64, 1, proof(t, svc)), true); rec.Code != 201 {
		t.Fatalf("create = %d", rec.Code)
	}
	// The create's 64 bytes count: topping up the rest of the hour fills it.
	board.ChargeCommitted(d.h, kit().ID, 67108864-64)
	wantErr(t, d.put(putBody(t, 1, 2, 64, 2, ""), false), 429, httperr.CodeRateLimited)
}

func TestCommittedWindowTracksManyBoards(t *testing.T) {
	d := newDirect(t, withMax(2))
	for i := range 2 {
		k := kitN(i)
		d.st.Seed(k.ID, k.Pub, board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 32)}, 20000)
		board.ChargeCommitted(d.h, k.ID, 67108864)
	}
	for i := range 2 {
		wantErr(t, d.putAs(kitN(i), putBody(t, 1, 2, 64, 2, ""), false, nil), 429, httperr.CodeRateLimited)
	}
	if n := board.CommittedKeys(d.h); n != 2 {
		t.Fatalf("tracked boards = %d", n)
	}
}

func TestRetryAfterRoundsUp(t *testing.T) {
	d := newDirect(t, withAltcha(newAltcha(t)))
	for range 30 {
		d.do("GET", "/altcha/challenge", "", nil, nil)
	}
	d.clk.Advance(58500 * time.Millisecond) // 1.5 s left in the window
	rec := d.do("GET", "/altcha/challenge", "", nil, nil)
	wantErr(t, rec, 429, httperr.CodeRateLimited)
	if ra := rec.Header().Get("Retry-After"); ra != "2" {
		t.Fatalf("Retry-After = %q, want 2 (1.5 s rounded up)", ra)
	}
}

func TestIfNoneMatchComparesEveryCharacter(t *testing.T) {
	d := newDirect(t)
	d.seed(3, 0xab)
	n := b64(bytes.Repeat([]byte{0xab}, 12))
	get := func(inm string) int {
		return d.do("GET", "/board", d.sign("GET", nil, false), nil, map[string]string{"If-None-Match": inm}).Code
	}
	if get(`"3.`+n+`"`) != 304 {
		t.Fatal("the exact tag is not 304")
	}
	for _, v := range []string{
		`"3.` + n + `x`,            // closing quote replaced
		`"3.` + n + `'`,            // closing quote replaced
		`"3.` + n[:15] + `A"`,      // last character of the nonce
		`"3.` + n + `""`,           // one character too many
		`"3.` + n[:len(n)-1] + `"`, // one character short
		`3.` + n + `"`,             // opening quote missing
		`'3.` + n + `"`,            // opening quote replaced
		`"4.` + n + `"`,            // another version
	} {
		if got := get(v); got != 200 {
			t.Errorf("If-None-Match %s = %d, want 200", v, got)
		}
	}
}

func TestGetRowVanishesBetweenHeaderAndRead(t *testing.T) {
	d := newDirect(t)
	d.seed(1, 1)
	d.st.readNotFound = true
	rec := d.do("GET", "/board", d.sign("GET", nil, false), nil, nil)
	wantErr(t, rec, 404, httperr.CodeNotFound)
	if rec.Header().Get("ETag") != "" {
		t.Fatal("ETag on a 404")
	}
}
