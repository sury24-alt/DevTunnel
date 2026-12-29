package routing

import (
	"cmp"
	"slices"
	"strings"
	"sync/atomic"
)

// Route sends requests under a path prefix to a tunnel.
type Route struct {
	PathPrefix  string `json:"path_prefix"`
	Tunnel      string `json:"tunnel"`
	StripPrefix bool   `json:"strip_prefix"`
}

// Workspace is one shared address in front of several developers' tunnels.
type Workspace struct {
	ID     string  `json:"id"`
	Slug   string  `json:"slug"`
	Public bool    `json:"public"`
	Routes []Route `json:"routes"`
}

// Match returns the most specific route for a path, or nil. The path is
// compared in its escaped form and in whole segments: /api matches /api and
// /api/x, but not /apis.
func (w *Workspace) Match(escapedPath string) *Route {
	for i := range w.Routes { // longest prefix first
		p := w.Routes[i].PathPrefix
		if p == "/" || escapedPath == p || strings.HasPrefix(escapedPath, p+"/") {
			return &w.Routes[i]
		}
	}
	return nil
}

// Workspaces is the current routing table. It is replaced as a whole. A nil
// *Workspaces is empty.
type Workspaces struct {
	bySlug atomic.Pointer[map[string]*Workspace]
}

func (t *Workspaces) Lookup(slug string) *Workspace {
	if t == nil {
		return nil
	}
	m := t.bySlug.Load()
	if m == nil {
		return nil
	}
	return (*m)[slug]
}

func (t *Workspaces) Replace(list []Workspace) {
	m := make(map[string]*Workspace, len(list))
	for _, w := range list {
		slices.SortFunc(w.Routes, func(a, b Route) int { return cmp.Compare(len(b.PathPrefix), len(a.PathPrefix)) })
		m[w.Slug] = &w
	}
	t.bySlug.Store(&m)
}
