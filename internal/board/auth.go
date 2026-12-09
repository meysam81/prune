package board

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// MaxClockSkew is how far a request's t may sit from the server's clock.
const MaxClockSkew = 120 * time.Second

// maxAuthHeader caps the Authorization value; the longest valid one (with k)
// is about 300 bytes.
const maxAuthHeader = 512

const authScheme = "Prune-Sig "

// ErrMalformedAuth is every parse failure; the answer is 400 invalid.
var ErrMalformedAuth = errors.New("board: malformed authorization")

// Auth is a parsed Prune-Sig header (spec 6.1). Key is nil unless the header
// carried k (a create), then 32 bytes.
type Auth struct {
	ID  ID
	T   int64
	D   [32]byte
	Sig [64]byte
	Key []byte
}

var b64 = base64.RawURLEncoding.Strict()

// ParseAuth parses the Authorization header strictly: one header, the scheme
// in its exact case, the parameters id, t, d, sig and optionally k in that
// order joined by ", ", nothing else. Every refusal is ErrMalformedAuth.
func ParseAuth(h http.Header) (Auth, error) {
	vals := h.Values("Authorization")
	if len(vals) != 1 {
		return Auth{}, ErrMalformedAuth
	}
	v := vals[0]
	if len(v) > maxAuthHeader || !strings.HasPrefix(v, authScheme) {
		return Auth{}, ErrMalformedAuth
	}
	for i := 0; i < len(v); i++ {
		if v[i] < 0x20 || v[i] > 0x7e {
			return Auth{}, ErrMalformedAuth
		}
	}
	parts := strings.Split(v[len(authScheme):], ", ")
	if len(parts) != 4 && len(parts) != 5 {
		return Auth{}, ErrMalformedAuth
	}
	var a Auth
	idStr, ok := strings.CutPrefix(parts[0], "id=")
	if !ok {
		return Auth{}, ErrMalformedAuth
	}
	if a.ID, ok = ParseID(idStr); !ok {
		return Auth{}, ErrMalformedAuth
	}
	tStr, ok := strings.CutPrefix(parts[1], "t=")
	if !ok {
		return Auth{}, ErrMalformedAuth
	}
	var err error
	if a.T, err = parseT(tStr); err != nil {
		return Auth{}, err
	}
	if !decodeInto(parts[2], "d=", a.D[:]) || !decodeInto(parts[3], "sig=", a.Sig[:]) {
		return Auth{}, ErrMalformedAuth
	}
	if len(parts) == 5 {
		a.Key = make([]byte, ed25519.PublicKeySize)
		if !decodeInto(parts[4], "k=", a.Key) {
			return Auth{}, ErrMalformedAuth
		}
	}
	return a, nil
}

// parseT accepts 1 to 10 ASCII digits without a leading zero (a lone 0 is
// fine: the skew check refuses it).
func parseT(s string) (int64, error) {
	if len(s) == 0 || len(s) > 10 || (len(s) > 1 && s[0] == '0') {
		return 0, ErrMalformedAuth
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, ErrMalformedAuth
		}
	}
	t, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0, ErrMalformedAuth
	}
	return t, nil
}

// decodeInto strictly decodes the value of part (after prefix) into dst,
// which must be filled exactly: the length is checked after decoding.
func decodeInto(part, prefix string, dst []byte) bool {
	s, ok := strings.CutPrefix(part, prefix)
	if !ok || len(s) != b64.EncodedLen(len(dst)) {
		return false
	}
	n, err := b64.Decode(dst, []byte(s))
	return err == nil && n == len(dst)
}

// Message is the signed message of spec 6.1: "prune/v1/req" NUL METHOD NUL
// boardId NUL decimal(t) NUL d (the 32 raw bytes).
func (a Auth) Message(method string) []byte {
	m := make([]byte, 0, 64+len(method))
	m = append(m, "prune/v1/req"...)
	m = append(m, 0)
	m = append(m, method...)
	m = append(m, 0)
	m = append(m, a.ID.String()...)
	m = append(m, 0)
	m = strconv.AppendInt(m, a.T, 10)
	m = append(m, 0)
	return append(m, a.D[:]...)
}

// Verify reports whether sig signs the message for method under pub. A key
// that is not 32 bytes never reaches crypto/ed25519, which panics on one.
func (a Auth) Verify(method string, pub []byte) bool {
	if len(pub) != ed25519.PublicKeySize {
		return false
	}
	return ed25519.Verify(pub, a.Message(method), a.Sig[:])
}

// SkewOK reports |now - t| <= MaxClockSkew, in whole seconds.
func (a Auth) SkewOK(now time.Time) bool {
	d := now.Unix() - a.T
	if d < 0 {
		d = -d
	}
	return d <= int64(MaxClockSkew/time.Second)
}
