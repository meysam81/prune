package board_test

import (
	"encoding/base64"
	"net/http"
	"strconv"
	"testing"

	"github.com/meysam81/prune/internal/board"
)

// render is the one canonical spelling of an Auth.
func render(a board.Auth) string {
	e := base64.RawURLEncoding
	s := "Prune-Sig id=" + a.ID.String() + ", t=" + strconv.FormatInt(a.T, 10) +
		", d=" + e.EncodeToString(a.D[:]) + ", sig=" + e.EncodeToString(a.Sig[:])
	if a.Key != nil {
		s += ", k=" + e.EncodeToString(a.Key)
	}
	return s
}

func FuzzParseAuth(f *testing.F) {
	f.Add(vectorHeader(false))
	f.Add(vectorHeader(true))
	f.Add("")
	f.Add("Prune-Sig ")
	f.Add("prune-sig id=x")
	f.Add("Prune-Sig id=F0E48QNTG6MN1BRCVDQRVQX86M, t=01, d=, sig=")
	f.Fuzz(func(t *testing.T, v string) {
		h := http.Header{}
		h.Add("Authorization", v)
		a, err := board.ParseAuth(h)
		if err != nil {
			return
		}
		if got := render(a); got != v {
			t.Fatalf("accepted %q but it renders as %q", v, got)
		}
		if a.Key != nil && len(a.Key) != 32 {
			t.Fatalf("key length %d", len(a.Key))
		}
		// Verify never panics, whatever the key length.
		a.Verify("PUT", a.Key)
	})
}
