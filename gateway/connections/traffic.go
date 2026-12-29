package connections

import (
	"net/http"
	"sort"
	"sync"
	"time"
)

// latencyBoundsMS are the upper bounds of the latency buckets. The backend
// has the same list in backend/services/metrics.py.
var latencyBoundsMS = []float64{5, 10, 25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 2000, 5000, 10000}

// Counts is one tunnel's traffic since the last report.
type Counts struct {
	TunnelID    string `json:"tunnel_id"`
	WorkspaceID string `json:"workspace_id"`
	Requests    int    `json:"requests"`
	Errors      int    `json:"errors"`
	Latency     []int  `json:"latency"`
}

// Traffic counts requests until they are reported to the control plane. It
// holds no paths, addresses or headers. A nil *Traffic counts nothing.
type Traffic struct {
	mu sync.Mutex
	m  map[string]*Counts
}

func (c *Traffic) entry(tunnelID, workspaceID string) *Counts {
	if c.m == nil {
		c.m = map[string]*Counts{}
	}
	e := c.m[tunnelID]
	if e == nil {
		e = &Counts{TunnelID: tunnelID, WorkspaceID: workspaceID, Latency: make([]int, len(latencyBoundsMS)+1)}
		c.m[tunnelID] = e
	}
	return e
}

func (c *Traffic) Record(t *Tunnel, status int, latency time.Duration) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	e := c.entry(t.TunnelID, t.User)
	e.Requests++
	if status >= http.StatusInternalServerError {
		e.Errors++
	}
	if status != http.StatusSwitchingProtocols {
		e.Latency[sort.SearchFloat64s(latencyBoundsMS, float64(latency)/float64(time.Millisecond))]++
	}
}

// Take returns the counts so far and starts again from zero.
func (c *Traffic) Take() []*Counts {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]*Counts, 0, len(c.m))
	for _, e := range c.m {
		out = append(out, e)
	}
	c.m = nil
	return out
}

// Return puts back counts whose report failed.
func (c *Traffic) Return(counts []*Counts) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, o := range counts {
		e := c.entry(o.TunnelID, o.WorkspaceID)
		e.Requests += o.Requests
		e.Errors += o.Errors
		for i, n := range o.Latency {
			e.Latency[i] += n
		}
	}
}
