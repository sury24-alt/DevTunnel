// Package lab makes requests fail on purpose, so that developers can see how
// their application copes. Network faults come from Toxiproxy, which runs
// inside the gateway; HTTP errors are answered by the gateway itself.
package lab

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Kinds of fault. All but HTTPError are Toxiproxy toxics.
const (
	Latency   = "latency"
	Timeout   = "timeout"
	Reset     = "reset"
	Cut       = "cut"
	Bandwidth = "bandwidth"
	HTTPError = "http_error"
)

// Fault is one rule, as the control plane sends it. The settings that its
// kind does not use are zero.
type Fault struct {
	ID          string  `json:"id"`
	WorkspaceID string  `json:"workspace_id"`
	Host        string  `json:"host"` // tunnel name or workspace address
	PathPrefix  string  `json:"path_prefix"`
	Percent     int     `json:"percent"`
	TTLSeconds  float64 `json:"ttl_seconds"`
	Kind        string  `json:"kind"`
	Settings    struct {
		DelayMS    int64 `json:"delay_ms"`
		JitterMS   int64 `json:"jitter_ms"`
		AfterMS    int64 `json:"after_ms"`
		AfterBytes int64 `json:"after_bytes"`
		KBPerSec   int64 `json:"kb_per_second"`
		Status     int   `json:"status"`
		RetryAfter int   `json:"retry_after"`
	} `json:"settings"`
}

// Active is a fault in force.
type Active struct {
	Fault
	until atomic.Int64 // Unix nanoseconds
	hits  atomic.Int64
	proxy *toxicProxy // nil for HTTPError
}

func (a *Active) expired() bool { return time.Now().UnixNano() >= a.until.Load() }

// Lab holds the faults in force. A nil *Lab has none.
type Lab struct {
	active atomic.Pointer[[]*Active] // most specific first

	mu     sync.Mutex
	broken map[string]bool // faults that could not be started, to say so once
	inner  *inner          // started with the first network fault
}

// Set replaces the faults. Each ends by itself after its TTL, even if the
// control plane is unreachable by then.
func (l *Lab) Set(faults []Fault) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	old := map[string]*Active{}
	for _, a := range l.list() {
		old[a.ID] = a
	}
	var next []*Active
	var failed error
	broken := map[string]bool{}
	for _, f := range faults {
		a := old[f.ID]
		if a == nil {
			var err error
			if a, err = l.start(f); err != nil {
				if !l.broken[f.ID] {
					failed = fmt.Errorf("fault %s: %w", f.ID, err)
				}
				broken[f.ID] = true
				continue
			}
		}
		delete(old, f.ID)
		a.until.Store(time.Now().Add(time.Duration(f.TTLSeconds * float64(time.Second))).UnixNano())
		next = append(next, a)
	}
	l.broken = broken
	slices.SortStableFunc(next, func(a, b *Active) int { return cmp.Compare(len(b.PathPrefix), len(a.PathPrefix)) })
	l.active.Store(&next)
	for _, a := range old {
		a.proxy.end()
	}
	return failed
}

// Expire ends the faults whose time is over. Set does so too; this is for
// when the control plane does not answer.
func (l *Lab) Expire() {
	l.mu.Lock()
	defer l.mu.Unlock()
	var next []*Active
	for _, a := range l.list() {
		if a.expired() {
			a.proxy.end()
		} else {
			next = append(next, a)
		}
	}
	l.active.Store(&next)
}

func (l *Lab) list() []*Active {
	if p := l.active.Load(); p != nil {
		return *p
	}
	return nil
}

func (l *Lab) start(f Fault) (*Active, error) {
	a := &Active{Fault: f}
	if f.Kind == HTTPError {
		if f.Settings.Status < 400 || f.Settings.Status > 599 {
			return nil, fmt.Errorf("status %d is not an error", f.Settings.Status)
		}
		return a, nil
	}
	if l.inner == nil {
		in, err := newInner()
		if err != nil {
			return nil, err
		}
		l.inner = in
	}
	var err error
	a.proxy, err = l.inner.newProxy(f)
	return a, err
}

// Pick returns the fault for a request, or nil. The most specific path wins,
// and among equals the first in the control plane's order. Its percentage
// then decides whether this request is hit.
func (l *Lab) Pick(workspaceID, host, escapedPath string, roll func(n int) int) *Active {
	if l == nil {
		return nil
	}
	for _, a := range l.list() {
		p := a.PathPrefix
		if a.WorkspaceID != workspaceID || a.Host != host || a.expired() ||
			(p != "/" && escapedPath != p && !strings.HasPrefix(escapedPath, p+"/")) {
			continue
		}
		if roll(100) >= a.Percent {
			return nil
		}
		a.hits.Add(1)
		return a
	}
	return nil
}

// Hits returns how many requests each fault has hit since it started.
func (l *Lab) Hits() map[string]int64 {
	out := map[string]int64{}
	for _, a := range l.list() {
		out[a.ID] = a.hits.Load()
	}
	return out
}

// RoundTrip sends a request through the fault. next is the undisturbed way.
func (l *Lab) RoundTrip(a *Active, req *http.Request, next http.RoundTripper) (*http.Response, error) {
	if a.Kind == HTTPError {
		return a.answer(req), nil
	}
	return a.proxy.roundTrip(req, next)
}

// Close ends all faults.
func (l *Lab) Close() {
	_ = l.Set(nil)
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.inner != nil {
		l.inner.close()
		l.inner = nil
	}
}
