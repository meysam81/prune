package board_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
)

const vectorT = 1796700000

func kit() boardtest.Keys {
	secret := make([]byte, 16)
	for i := range secret {
		secret[i] = byte(i)
	}
	return boardtest.DeriveKeys(secret)
}

func vectorHeader(withKey bool) string {
	return boardtest.AuthHeader(kit(), "PUT", vectorT, []byte("{}"), withKey)
}

func hdr(vals ...string) http.Header {
	h := http.Header{}
	for _, v := range vals {
		h.Add("Authorization", v)
	}
	return h
}

func TestParseAuthVector(t *testing.T) {
	k := kit()
	a, err := board.ParseAuth(hdr(vectorHeader(false)))
	if err != nil {
		t.Fatal(err)
	}
	if a.ID != k.ID || a.T != vectorT || a.Key != nil {
		t.Fatalf("auth = %+v", a)
	}
	wantMsg := "7072756e652f76312f72657100505554004630453438514e5447364d4e314252435644515256515838364d00313739363730303030300044136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
	if got := hex.EncodeToString(a.Message("PUT")); got != wantMsg {
		t.Fatalf("message = %s", got)
	}
	if !a.Verify("PUT", k.Pub) {
		t.Fatal("valid signature refused")
	}
	if a.Verify("GET", k.Pub) {
		t.Fatal("signature verified for another method")
	}
	if a.Verify("PUT", k.Pub[:31]) {
		t.Fatal("31-byte key verified")
	}
	if a.Verify("PUT", nil) {
		t.Fatal("nil key verified")
	}
	other := boardtest.DeriveKeys(bytes.Repeat([]byte{9}, 16))
	if a.Verify("PUT", other.Pub) {
		t.Fatal("another key verified")
	}
	wantSig := "b75409e91e0303d31081a9d4f14fc1222a3fd73bf31b1d0496727d8e579de21fee2cb53a0ad9f69a7f42dd9527885b8150365d1fc9003cc81c57a565315c790d"
	if hex.EncodeToString(a.Sig[:]) != wantSig {
		t.Fatalf("sig = %x", a.Sig)
	}
	ak, err := board.ParseAuth(hdr(vectorHeader(true)))
	if err != nil || !bytes.Equal(ak.Key, k.Pub) {
		t.Fatalf("with key: %+v, %v", ak, err)
	}
}

func TestParseAuthRefuses(t *testing.T) {
	good := vectorHeader(true)
	parts := strings.Split(good, ", ") // "Prune-Sig id=..", "t=..", "d=..", "sig=..", "k=.."
	id, tt, d, sig, k := parts[0][len("Prune-Sig "):], parts[1], parts[2], parts[3], parts[4]
	build := func(ps ...string) string { return "Prune-Sig " + strings.Join(ps, ", ") }
	val := func(p string) string { return p[strings.Index(p, "=")+1:] }

	rows := map[string]http.Header{
		"no header":        {},
		"two headers":      hdr(good, good),
		"lower scheme":     hdr("prune-sig " + good[len("Prune-Sig "):]),
		"bearer":           hdr("Bearer abc"),
		"scheme only":      hdr("Prune-Sig"),
		"scheme and space": hdr("Prune-Sig "),
		"no id":            hdr(build(tt, d, sig)),
		"no t":             hdr(build(id, d, sig)),
		"no d":             hdr(build(id, tt, sig)),
		"no sig":           hdr(build(id, tt, d)),
		"k before sig":     hdr(build(id, tt, d, k, sig)),
		"swapped":          hdr(build(id, d, tt, sig)),
		"comma no space":   hdr(strings.Replace(good, ", t=", ",t=", 1)),
		"extra space":      hdr(strings.Replace(good, ", t=", ",  t=", 1)),
		"trailing space":   hdr(good + " "),
		"tab":              hdr(strings.Replace(good, ", t=", ",\tt=", 1)),
		"cr":               hdr(strings.Replace(good, ", t=", ", \rt=", 1)),
		"lf":               hdr(strings.Replace(good, ", d=", ", \nd=", 1)),
		"t sign":           hdr(build(id, "t=+1796700000", d, sig)),
		"t space":          hdr(build(id, "t= 1796700000", d, sig)),
		"t leading zero":   hdr(build(id, "t=0123", d, sig)),
		"t 11 digits":      hdr(build(id, "t=17967000000", d, sig)),
		"t empty":          hdr(build(id, "t=", d, sig)),
		"t letters":        hdr(build(id, "t=17x", d, sig)),
		"id lower":         hdr(build(strings.ToLower(id), tt, d, sig)),
		"id 25":            hdr(build(id[:len(id)-1], tt, d, sig)),
		"id 27":            hdr(build(id+"0", tt, d, sig)),
		"id non canonical": hdr(build(id[:len(id)-1]+"X", tt, d, sig)),
		"d padded":         hdr(build(id, tt, d+"=", sig)),
		"d 42":             hdr(build(id, tt, d[:len(d)-1], sig)),
		"d 44":             hdr(build(id, tt, d+"A", sig)),
		"d trailing bits":  hdr(build(id, tt, "d="+val(d)[:42]+"B", sig)),
		"d plus":           hdr(build(id, tt, "d=+"+val(d)[1:], sig)),
		"d slash":          hdr(build(id, tt, "d=/"+val(d)[1:], sig)),
		"sig 85":           hdr(build(id, tt, d, sig+"A")),
		"sig 86 bad tail":  hdr(build(id, tt, d, "sig="+val(sig)[:85]+"B")),
		"k 42":             hdr(build(id, tt, d, sig, k[:len(k)-1])),
		"k padded":         hdr(build(id, tt, d, sig, k+"=")),
		"fifth param":      hdr(build(id, tt, d, sig, k, "x=1")),
		"unknown param":    hdr(build(id, tt, d, sig, "z="+val(k))),
		"513 bytes":        hdr(good + strings.Repeat("A", 513-len(good))),
		"non ascii":        hdr(strings.Replace(good, ", t=", ", t=\xc3\xa9", 1)),
		"huge":             hdr("Prune-Sig " + strings.Repeat("A", 10<<20)),
		"empty value":      hdr(""),
	}
	for name, h := range rows {
		t.Run(name, func(t *testing.T) {
			if _, err := board.ParseAuth(h); !errors.Is(err, board.ErrMalformedAuth) {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

func TestParseAuthTZero(t *testing.T) {
	k := kit()
	d := sha256.Sum256(nil)
	e := base64.RawURLEncoding
	h := "Prune-Sig id=" + k.ID.String() + ", t=0, d=" + e.EncodeToString(d[:]) + ", sig=" + e.EncodeToString(make([]byte, 64))
	a, err := board.ParseAuth(hdr(h))
	if err != nil || a.T != 0 {
		t.Fatalf("t=0: %+v, %v", a, err)
	}
	if a.SkewOK(time.Unix(vectorT, 0)) {
		t.Fatal("t=0 is in the skew window")
	}
}

func TestSkew(t *testing.T) {
	now := time.Unix(vectorT, 0)
	for _, tc := range []struct {
		dt   int64
		want bool
	}{{0, true}, {120, true}, {-120, true}, {121, false}, {-121, false}} {
		a := board.Auth{T: vectorT + tc.dt}
		if got := a.SkewOK(now); got != tc.want {
			t.Errorf("t = now%+d: %v", tc.dt, got)
		}
	}
	// A sub-second now does not widen the window on either side.
	frac := time.Unix(vectorT, 900_000_000)
	if !(board.Auth{T: vectorT + 120}).SkewOK(frac) || (board.Auth{T: vectorT - 121}).SkewOK(frac) {
		t.Fatal("fractional now")
	}
	if board.MaxClockSkew != 120*time.Second {
		t.Fatal("MaxClockSkew")
	}
}

func TestMessageLayout(t *testing.T) {
	var id board.ID
	id[0] = 1
	var d [32]byte
	for i := range d {
		d[i] = byte(0xf0 + i%16)
	}
	a := board.Auth{ID: id, T: 42, D: d}
	want := append([]byte("prune/v1/req\x00DELETE\x00"+id.String()+"\x0042\x00"), d[:]...)
	if got := a.Message("DELETE"); !bytes.Equal(got, want) {
		t.Fatalf("message = %q", got)
	}
	if !bytes.Equal(a.Message("PUT"), boardtest.Message("PUT", id, 42, d)) {
		t.Fatal("differs from the test kit")
	}
}

func TestVerifyWrongLengthKeysNeverPanic(t *testing.T) {
	a, err := board.ParseAuth(hdr(vectorHeader(false)))
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{0, 1, 31, 33, 64} {
		if a.Verify("PUT", make([]byte, n)) {
			t.Fatalf("len %d verified", n)
		}
	}
	pub := ed25519.PublicKey(kit().Pub)
	a.Sig[0] ^= 1
	if a.Verify("PUT", pub) {
		t.Fatal("tampered signature verified")
	}
}
