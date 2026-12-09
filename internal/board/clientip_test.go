package board_test

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/meysam81/prune/internal/board"
)

func prefixes(t *testing.T, cidrs ...string) []netip.Prefix {
	t.Helper()
	var out []netip.Prefix
	for _, c := range cidrs {
		out = append(out, netip.MustParsePrefix(c))
	}
	return out
}

func req(remote string, xff ...string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = remote
	for _, v := range xff {
		r.Header.Add("X-Forwarded-For", v)
	}
	return r
}

func TestKey(t *testing.T) {
	loop := prefixes(t, "127.0.0.0/8")
	both := prefixes(t, "127.0.0.0/8", "10.0.0.0/8")
	tests := []struct {
		name    string
		trusted []netip.Prefix
		r       *http.Request
		want    string
	}{
		{"untrusted peer ignores forwarded", nil, req("203.0.113.9:1234", "1.2.3.4"), "203.0.113.9"},
		{"untrusted peer with a trusted list", loop, req("203.0.113.9:1234", "1.2.3.4"), "203.0.113.9"},
		{"spoofed leftmost via trusted proxy", loop, req("127.0.0.1:1", "9.9.9.9, 198.51.100.7"), "198.51.100.7"},
		{"chain of trusted proxies", both, req("127.0.0.1:1", "198.51.100.7, 10.1.1.1, 127.0.0.1"), "198.51.100.7"},
		{"all trusted falls back to the peer", both, req("127.0.0.1:1", "10.1.1.1, 127.0.0.2"), "127.0.0.1"},
		{"no header behind a trusted peer", loop, req("127.0.0.1:1"), "127.0.0.1"},
		{"garbage entry stops the walk", loop, req("127.0.0.1:1", "198.51.100.7, garbage"), "127.0.0.1"},
		{"garbage left of a good entry is never reached", loop, req("127.0.0.1:1", "garbage, 198.51.100.7"), "198.51.100.7"},
		{"empty entry stops the walk", loop, req("127.0.0.1:1", "198.51.100.7, "), "127.0.0.1"},
		{"multiple header lines, last line first", loop, req("127.0.0.1:1", "9.9.9.9", "8.8.8.8, 198.51.100.7"), "198.51.100.7"},
		{"multiple header lines, trusted tail", both, req("127.0.0.1:1", "9.9.9.9, 198.51.100.7", "10.0.0.1"), "198.51.100.7"},
		{"v6 shares a /64", nil, req("[2001:db8:1:2:aaaa::1]:1"), "2001:db8:1:2::"},
		{"v6 same /64", nil, req("[2001:db8:1:2:bbbb::9]:1"), "2001:db8:1:2::"},
		{"v6 other /64", nil, req("[2001:db8:1:3::1]:1"), "2001:db8:1:3::"},
		{"v4-mapped v6", nil, req("[::ffff:1.2.3.4]:5555"), "1.2.3.4"},
		{"zone dropped", nil, req("[fe80::1%eth0]:80"), "fe80::"},
		{"v6 client behind a trusted proxy", loop, req("127.0.0.1:1", "2001:db8:1:2:cccc::5"), "2001:db8:1:2::"},
		{"v4-mapped entry", loop, req("127.0.0.1:1", "::ffff:198.51.100.7"), "198.51.100.7"},
		{"unparsable peer is one bucket", nil, req("nonsense"), "invalid IP"},
		{"unparsable peer ignores forwarded", loop, req("nonsense", "198.51.100.7"), "invalid IP"},
		{"peer without a port", nil, req("203.0.113.9"), "203.0.113.9"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := (&board.IPResolver{Trusted: tt.trusted}).Key(tt.r)
			if got.String() != tt.want {
				t.Fatalf("key = %s, want %s", got, tt.want)
			}
		})
	}
}

func TestKeyV6Slash64Equality(t *testing.T) {
	r := &board.IPResolver{}
	a := r.Key(req("[2001:db8:1:2:aaaa::1]:1"))
	b := r.Key(req("[2001:db8:1:2:bbbb::9]:1"))
	c := r.Key(req("[2001:db8:1:3::1]:1"))
	if a != b || a == c {
		t.Fatalf("a=%s b=%s c=%s", a, b, c)
	}
}

func TestWarnOnce(t *testing.T) {
	r := &board.IPResolver{}
	if r.WarnIfUnset(req("203.0.113.9:1")) {
		t.Fatal("warned without X-Forwarded-For")
	}
	if !r.WarnIfUnset(req("203.0.113.9:1", "1.2.3.4")) {
		t.Fatal("no warning on the first forwarded request")
	}
	if r.WarnIfUnset(req("203.0.113.9:1", "1.2.3.4")) {
		t.Fatal("warned twice")
	}
	trusted := &board.IPResolver{Trusted: prefixes(t, "127.0.0.0/8")}
	if trusted.WarnIfUnset(req("127.0.0.1:1", "1.2.3.4")) {
		t.Fatal("warned although proxies are configured")
	}
}
