// Package connections tracks the agents currently connected to this gateway.
package connections

import (
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"

	"github.com/sury24-alt/devtunnel/gateway/protocol"
)

var (
	ErrConflict = errors.New("this name is in use by another running agent")
	ErrQuota    = errors.New("tunnel quota reached")
)

// Tunnel is one registered agent connection. Fields are immutable once added.
type Tunnel struct {
	Name       string
	User       string
	KeyID      string
	InstanceID string
	Public     bool
	Session    *protocol.Session
	Limiter    *rate.Limiter
	Since      time.Time

	ready atomic.Bool
}

// SetReady makes the tunnel visible to Lookup. It is separate from Add so
// that the agent gets its WELCOME before any request.
func (t *Tunnel) SetReady() { t.ready.Store(true) }

type Registry struct {
	maxPerUser, maxTotal int

	mu     sync.RWMutex
	byName map[string]*Tunnel
}

func NewRegistry(maxPerUser, maxTotal int) *Registry {
	return &Registry{maxPerUser: maxPerUser, maxTotal: maxTotal, byName: map[string]*Tunnel{}}
}

// Add registers t. An agent that reconnects before the gateway has noticed
// its old connection died replaces that connection.
func (r *Registry) Add(t *Tunnel) error {
	r.mu.Lock()
	old := r.byName[t.Name]
	if old != nil && (old.User != t.User || old.InstanceID != t.InstanceID) {
		r.mu.Unlock()
		return ErrConflict
	}
	if old == nil {
		mine := 0
		for _, o := range r.byName {
			if o.User == t.User {
				mine++
			}
		}
		if mine >= r.maxPerUser || len(r.byName) >= r.maxTotal {
			r.mu.Unlock()
			return ErrQuota
		}
	}
	r.byName[t.Name] = t
	r.mu.Unlock()
	if old != nil {
		go old.Session.Close(websocket.StatusGoingAway, "replaced by a newer connection")
	}
	return nil
}

// Remove unregisters t, unless a newer connection already took its place.
func (r *Registry) Remove(t *Tunnel) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.byName[t.Name] == t {
		delete(r.byName, t.Name)
	}
}

func (r *Registry) Lookup(name string) *Tunnel {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if t := r.byName[name]; t != nil && t.ready.Load() {
		return t
	}
	return nil
}

func (r *Registry) Len() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return len(r.byName)
}

// CloseWhere ends every tunnel that match selects and waits for them.
func (r *Registry) CloseWhere(match func(*Tunnel) bool, code websocket.StatusCode, reason string) {
	r.mu.RLock()
	var hit []*Tunnel
	for _, t := range r.byName {
		if match(t) {
			hit = append(hit, t)
		}
	}
	r.mu.RUnlock()
	var wg sync.WaitGroup
	for _, t := range hit {
		wg.Go(func() { t.Session.Close(code, reason) })
	}
	wg.Wait()
}
