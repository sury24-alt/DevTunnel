// Package tunnel keeps a local port reachable through the gateway.
package tunnel

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	mrand "math/rand/v2"
	"net/http"
	"time"

	"github.com/coder/websocket"

	"github.com/sury24-alt/devtunnel/agent/auth"
	"github.com/sury24-alt/devtunnel/agent/transport"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
)

type Options struct {
	Auth        *auth.Client
	Port        int
	Name        string // empty: the gateway generates one
	Public      bool
	RewriteHost bool
	Version     string

	PingInterval time.Duration

	// Callbacks are optional. OnRequest may be called concurrently.
	OnConnected    func(name string, w *protocol.Welcome)
	OnDisconnected func(err error, retryIn time.Duration)
	OnRequest      func(RequestLog)
}

const (
	minBackoff = 250 * time.Millisecond
	maxBackoff = 3 * time.Second // keeps recovery within the 5 s target
)

// Run connects and stays connected until ctx is done or an error occurs that
// retrying cannot fix. A failure of the very first attempt is returned.
func Run(ctx context.Context, o Options) error {
	fwd := newForwarder(o.Port, o.RewriteHost, o.OnRequest)
	defer fwd.transport.CloseIdleConnections()
	hello := protocol.Hello{InstanceID: rand.Text(), Public: o.Public, Version: o.Version, LocalPort: o.Port}
	everConnected := false
	backoff := minBackoff
	for {
		up, err := runOnce(ctx, &o, fwd, hello)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if up > 0 {
			everConnected = true
		}
		if !everConnected || permanent(err) {
			return explain(err)
		}
		if up > 10*time.Second {
			backoff = minBackoff
		}
		// Jitter keeps many agents from returning at the same instant after
		// a gateway restart.
		wait := backoff/2 + mrand.N(backoff/2)
		backoff = min(backoff*2, maxBackoff)
		if o.OnDisconnected != nil {
			o.OnDisconnected(err, wait)
		}
		// A connection made before the network changed may be dead.
		o.Auth.HTTP.CloseIdleConnections()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}

// runOnce makes one connection and serves it. It returns how long the tunnel
// was up, or 0 if it never was.
func runOnce(ctx context.Context, o *Options, fwd *forwarder, hello protocol.Hello) (time.Duration, error) {
	tok, err := o.Auth.TunnelToken(ctx, o.Name, o.Public)
	if err != nil {
		return 0, err
	}
	ws, welcome, err := transport.Dial(ctx, o.Auth.HTTP, o.Auth.Server, tok.Token, hello)
	if err != nil {
		return 0, err
	}
	o.Name = tok.Name // keep the same address across reconnects
	start := time.Now()
	s := protocol.NewSession(ws, protocol.Config{
		Handler: fwd.serve, PingInterval: o.PingInterval,
		// The gateway enforces the real limit. This one is a safety net, and
		// is higher because the agent frees a finished stream slightly later.
		MaxStreams: 4 * protocol.DefaultMaxStreams,
	})
	if o.OnConnected != nil {
		go o.OnConnected(tok.Name, welcome)
	}
	err = s.Run(ctx)
	return max(time.Since(start), 1), err
}

func permanent(err error) bool {
	switch websocket.CloseStatus(err) {
	case protocol.CloseBadHandshake, protocol.CloseRevoked, protocol.CloseForbidden, protocol.CloseConflict:
		return true
	}
	if se, ok := errors.AsType[*transport.StatusError](err); ok {
		switch se.Code {
		case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden:
			return true
		}
	}
	return false
}

func explain(err error) error {
	if ce, ok := errors.AsType[websocket.CloseError](err); ok && ce.Reason != "" {
		if ce.Code == protocol.CloseConflict {
			return fmt.Errorf("%s; if you just closed it, wait 20 seconds and retry", ce.Reason)
		}
		return errors.New(ce.Reason)
	}
	return err
}
