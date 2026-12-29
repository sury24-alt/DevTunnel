package controlplane

import (
	"context"
	"log/slog"
	"time"

	"github.com/sury24-alt/devtunnel/gateway/connections"
	"github.com/sury24-alt/devtunnel/gateway/inspect"
	"github.com/sury24-alt/devtunnel/gateway/lab"
	"github.com/sury24-alt/devtunnel/gateway/metrics"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
	"github.com/sury24-alt/devtunnel/gateway/routing"
)

const (
	syncInterval = 2 * time.Second
	kickDelay    = 100 * time.Millisecond // lets a burst of changes share one sync
)

// Link keeps the gateway and the control plane in step. Each sync reports the
// live tunnels and their traffic, and brings back the connections to end, the
// faults to simulate and any new routes.
//
// While the control plane is down, new tunnels are refused, because it issues
// their tokens. Existing tunnels and routes keep working, but revocations
// wait until it returns.
type Link struct {
	Workspaces *routing.Workspaces
	Traffic    *connections.Traffic
	Inspector  *inspect.Inspector
	Lab        *lab.Lab

	client  *Client
	reg     *connections.Registry
	metrics *metrics.Metrics
	log     *slog.Logger
	kick    chan struct{}
	version string // of the routes; used by one goroutine at a time
}

func NewLink(c *Client, reg *connections.Registry, m *metrics.Metrics, log *slog.Logger) *Link {
	return &Link{
		Workspaces: &routing.Workspaces{}, Traffic: &connections.Traffic{}, Inspector: &inspect.Inspector{},
		Lab:    &lab.Lab{},
		client: c, reg: reg, metrics: m, log: log, kick: make(chan struct{}, 1),
	}
}

// Kick asks for a sync soon, because a tunnel came or went.
func (l *Link) Kick() {
	select {
	case l.kick <- struct{}{}:
	default:
	}
}

// Run syncs until ctx is done.
func (l *Link) Run(ctx context.Context) {
	tick := time.NewTicker(syncInterval)
	defer tick.Stop()
	failing := false
	for {
		err := l.sync(ctx, l.reg.List())
		if ctx.Err() != nil {
			return
		}
		if err != nil && !failing {
			l.log.Error("cannot reach the control plane; existing tunnels keep running", "error", err)
		} else if err == nil && failing {
			l.log.Info("control plane is back")
		}
		failing = err != nil
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-l.kick:
			select {
			case <-ctx.Done():
				return
			case <-time.After(kickDelay):
			}
		}
	}
}

// Finish sends the last traffic and reports that no tunnels are left. Call it
// after Run has returned.
func (l *Link) Finish() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := l.sync(ctx, nil); err != nil {
		l.log.Error("cannot send the last report", "error", err)
	}
}

func (l *Link) sync(ctx context.Context, tunnels []*connections.Tunnel) error {
	in := &syncRequest{Tunnels: []liveTunnel{}, Traffic: l.Traffic.Take(), RoutesVersion: l.version, FaultHits: l.Lab.Hits()}
	for _, t := range tunnels {
		in.Tunnels = append(in.Tunnels, liveTunnel{
			ConnectionID: t.ID, TunnelID: t.TunnelID, WorkspaceID: t.User, KeyID: t.KeyID, Public: t.Public,
			LocalPort: t.LocalPort, AgentVersion: t.Version, ConnectedAt: t.Since,
		})
	}
	out, err := l.client.sync(ctx, in)
	l.metrics.Sync(err)
	if err != nil {
		l.Traffic.Return(in.Traffic)
		l.Lab.Expire()
		return err
	}
	if out.Workspaces != nil {
		l.Workspaces.Replace(*out.Workspaces)
	}
	l.version = out.RoutesVersion
	l.Inspector.SetEnabled(out.Inspect)
	if err := l.Lab.Set(out.Faults); err != nil {
		l.log.Error("cannot start a fault", "error", err)
	}
	if entries := l.Inspector.Take(); len(entries) > 0 {
		// A failure must not hold up the next sync, so these are not kept.
		if err := l.client.report(ctx, entries); err != nil {
			l.log.Warn("inspected requests were lost", "count", len(entries), "error", err)
		}
	}
	if len(out.Close) > 0 {
		end := map[string]bool{}
		for _, id := range out.Close {
			end[id] = true
		}
		// Not waited for: an agent that is slow to close must not delay the
		// next sync.
		go l.reg.CloseWhere(func(t *connections.Tunnel) bool { return end[t.ID] },
			protocol.CloseRevoked, "access was revoked or the tunnel was deleted in the dashboard")
	}
	return nil
}
