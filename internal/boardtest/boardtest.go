// Package boardtest holds the shared test kit of the signed board API: key
// derivation and request signing exactly as the client does them. Tests only.
package boardtest

import (
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base64"
	"strconv"

	"github.com/meysam81/prune/internal/board"
)

// Keys are what a recovery secret derives.
type Keys struct {
	ID   board.ID
	Seed [32]byte
	Pub  ed25519.PublicKey
	DEK  [32]byte
}

func mustKey(secret, salt []byte, info string, n int) []byte {
	b, err := hkdf.Key(sha256.New, secret, salt, info, n)
	if err != nil {
		panic(err)
	}
	return b
}

// DeriveKeys follows spec section 4: HKDF-SHA-256, ikm = secret,
// salt = SHA-256("prune/v1/recovery").
func DeriveKeys(secret []byte) Keys {
	salt := sha256.Sum256([]byte("prune/v1/recovery"))
	var k Keys
	copy(k.ID[:], mustKey(secret, salt[:], "prune/v1/rk/lookup", 16))
	copy(k.Seed[:], mustKey(secret, salt[:], "prune/v1/rk/sign", 32))
	copy(k.DEK[:], mustKey(secret, salt[:], "prune/v1/dek", 32))
	k.Pub = ed25519.NewKeyFromSeed(k.Seed[:]).Public().(ed25519.PublicKey)
	return k
}

// Message is the signed message of spec 6.1.
func Message(method string, id board.ID, t int64, d [32]byte) []byte {
	m := []byte("prune/v1/req")
	m = append(m, 0)
	m = append(m, method...)
	m = append(m, 0)
	m = append(m, id.String()...)
	m = append(m, 0)
	m = strconv.AppendInt(m, t, 10)
	m = append(m, 0)
	return append(m, d[:]...)
}

// AuthHeader builds a full Authorization header value for body.
func AuthHeader(k Keys, method string, t int64, body []byte, withKey bool) string {
	d := sha256.Sum256(body)
	sig := ed25519.Sign(ed25519.NewKeyFromSeed(k.Seed[:]), Message(method, k.ID, t, d))
	e := base64.RawURLEncoding
	h := "Prune-Sig id=" + k.ID.String() + ", t=" + strconv.FormatInt(t, 10) +
		", d=" + e.EncodeToString(d[:]) + ", sig=" + e.EncodeToString(sig)
	if withKey {
		h += ", k=" + e.EncodeToString(k.Pub)
	}
	return h
}
