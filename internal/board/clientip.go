package board

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"
)

// IPResolver names the client behind a request for the limiters (spec 7.2):
// the peer, unless the peer is inside Trusted; then the rightmost
// X-Forwarded-For entry that is not. Methods take a pointer receiver: the
// resolver holds the warn-once flag.
type IPResolver struct {
	Trusted []netip.Prefix

	warned atomic.Bool
}

func (r *IPResolver) trusted(a netip.Addr) bool {
	for _, p := range r.Trusted {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// Key is the limiter key of req: an IPv4 address, or an IPv6 address masked
// to its /64. An unparsable peer is the zero Addr, one shared bucket.
func (r *IPResolver) Key(req *http.Request) netip.Addr {
	peer := peerAddr(req.RemoteAddr)
	client := peer
	if peer.IsValid() && r.trusted(peer) {
		client = r.forwarded(req.Header.Values("X-Forwarded-For"), peer)
	}
	if client.Is6() {
		return netip.PrefixFrom(client, 64).Masked().Addr()
	}
	return client
}

// forwarded walks the X-Forwarded-For entries from the right. The first one
// that parses and is not trusted is the client; one that does not parse ends
// the walk at the peer, and so does running out of entries.
func (r *IPResolver) forwarded(lines []string, peer netip.Addr) netip.Addr {
	for i := len(lines) - 1; i >= 0; i-- {
		entries := strings.Split(lines[i], ",")
		for j := len(entries) - 1; j >= 0; j-- {
			a, err := netip.ParseAddr(strings.TrimSpace(entries[j]))
			if err != nil {
				return peer
			}
			a = a.Unmap().WithZone("")
			if !r.trusted(a) {
				return a
			}
		}
	}
	return peer
}

func peerAddr(remote string) netip.Addr {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	a, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}
	}
	return a.Unmap().WithZone("")
}

// WarnIfUnset returns true once per process when no proxy is trusted and a
// request carries X-Forwarded-For: the operator probably runs behind a proxy
// and every user shares the proxy's bucket. The caller logs it.
func (r *IPResolver) WarnIfUnset(req *http.Request) bool {
	if len(r.Trusted) > 0 || len(req.Header.Values("X-Forwarded-For")) == 0 {
		return false
	}
	return r.warned.CompareAndSwap(false, true)
}
