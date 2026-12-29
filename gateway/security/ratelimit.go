package security

import (
	"net/netip"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// IPLimiter is a token bucket per client address. State is per process;
// a multi-gateway deployment needs a shared store such as Redis (Phase 2).
type IPLimiter struct {
	limit rate.Limit
	burst int

	mu    sync.Mutex
	m     map[netip.Prefix]*ipEntry
	swept time.Time
}

type ipEntry struct {
	l    *rate.Limiter
	seen time.Time
}

const ipIdle = 10 * time.Minute

func NewIPLimiter(limit rate.Limit, burst int) *IPLimiter {
	return &IPLimiter{limit: limit, burst: burst, m: map[netip.Prefix]*ipEntry{}, swept: time.Now()}
}

func (l *IPLimiter) Allow(ip netip.Addr) bool {
	ip = ip.Unmap()
	bits := 32
	if ip.Is6() {
		bits = 64 // one IPv6 customer normally controls a whole /64
	}
	key, _ := ip.Prefix(bits)
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.swept) > ipIdle {
		for k, e := range l.m {
			if now.Sub(e.seen) > ipIdle {
				delete(l.m, k)
			}
		}
		l.swept = now
	}
	e := l.m[key]
	if e == nil {
		e = &ipEntry{l: rate.NewLimiter(l.limit, l.burst)}
		l.m[key] = e
	}
	e.seen = now
	return e.l.Allow()
}
