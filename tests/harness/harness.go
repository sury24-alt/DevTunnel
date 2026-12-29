// Package harness runs a real gateway and real agents inside a test process.
// All traffic crosses TCP and TLS on the loopback interface.
package harness

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/sury24-alt/devtunnel/agent/auth"
	"github.com/sury24-alt/devtunnel/agent/transport"
	"github.com/sury24-alt/devtunnel/agent/tunnel"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
	"github.com/sury24-alt/devtunnel/gateway/security"
	"github.com/sury24-alt/devtunnel/gateway/server"
)

const Domain = "devtunnel.test"

type Gateway struct {
	TB     testing.TB
	Addr   string // real listening address
	Base   string // https://devtunnel.test:PORT
	CAFile string
	Keys   *security.KeyStore
	Signer *security.Signer
}

// Start runs a gateway until the test ends.
func Start(tb testing.TB, change func(*server.Config)) *Gateway {
	tb.Helper()
	dir := tb.TempDir()
	ca, cert, key, err := security.DevCertificate(dir, Domain)
	check(tb, err)
	rel, err := security.NewCertReloader(cert, key)
	check(tb, err)
	keys, err := security.OpenKeyStore(dir)
	check(tb, err)
	names, err := security.OpenNameStore(dir, 20)
	check(tb, err)
	secret, err := security.LoadSecret("", dir)
	check(tb, err)
	signer, err := security.NewSigner(secret)
	check(tb, err)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	check(tb, err)
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	g := &Gateway{TB: tb, Addr: ln.Addr().String(), Base: "https://" + net.JoinHostPort(Domain, port), CAFile: ca, Keys: keys, Signer: signer}
	cfg := server.Config{
		PublicURL: g.Base, Region: "test", Keys: keys, Names: names, Signer: signer,
		TunnelRate: 1e6, TunnelBurst: 1e6, APIRate: 1e6, APIBurst: 1e6, KeyReload: 50 * time.Millisecond,
	}
	if change != nil {
		change(&cfg)
	}
	srv, err := server.New(cfg)
	check(tb, err)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); _ = srv.Serve(ctx, ln, rel.TLSConfig()) }()
	tb.Cleanup(func() { cancel(); <-done })
	return g
}

func check(tb testing.TB, err error) {
	tb.Helper()
	if err != nil {
		tb.Fatal(err)
	}
}

// NewKey creates an API key for user.
func (g *Gateway) NewKey(user string) (secret, id string) {
	g.TB.Helper()
	s, k, err := g.Keys.Create(user)
	check(g.TB, err)
	return s, k.ID
}

// HTTP returns a client that reaches every name at via (default: the gateway)
// and does not follow redirects.
func (g *Gateway) HTTP(via string) *http.Client {
	g.TB.Helper()
	if via == "" {
		via = g.Addr
	}
	hc, err := transport.NewHTTPClient(g.CAFile)
	check(g.TB, err)
	tr := hc.Transport.(*http.Transport)
	tr.Proxy = nil
	tr.MaxIdleConnsPerHost = 1000
	tr.DisableCompression = true
	tr.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", via)
	}
	hc.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	g.TB.Cleanup(hc.CloseIdleConnections)
	return hc
}

// Dial opens a TLS connection to the gateway for raw HTTP.
func (g *Gateway) Dial(host string) net.Conn {
	g.TB.Helper()
	cfg := g.HTTP("").Transport.(*http.Transport).TLSClientConfig.Clone()
	cfg.ServerName = host
	c, err := tls.Dial("tcp", g.Addr, cfg)
	check(g.TB, err)
	g.TB.Cleanup(func() { c.Close() })
	_ = c.SetDeadline(time.Now().Add(20 * time.Second))
	return c
}

func (g *Gateway) Auth(apiKey, via string) *auth.Client {
	return &auth.Client{HTTP: g.HTTP(via), Server: g.Base, APIKey: apiKey}
}

type Agent struct {
	Name, URL, Host string
	Stop            func()
	Done            chan error // receives Run's result
	Connected       chan string
	Disconnected    chan error
	Auth            *auth.Client
}

type AgentOptions struct {
	Key    string
	Name   string
	Port   int
	Public bool
	Via    string // connect through this address instead of the gateway's
	Ping   time.Duration
	Mod    func(*tunnel.Options)
}

// TryAgent starts an agent and returns once it is connected or has failed.
func (g *Gateway) TryAgent(o AgentOptions) (*Agent, error) {
	g.TB.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	a := &Agent{Done: make(chan error, 1), Connected: make(chan string, 100), Disconnected: make(chan error, 100), Auth: g.Auth(o.Key, o.Via)}
	opt := tunnel.Options{
		Auth: a.Auth, Port: o.Port, Name: o.Name, Public: o.Public, Version: "test", PingInterval: o.Ping,
		OnConnected:    func(_ string, w *protocol.Welcome) { a.Connected <- w.PublicURL },
		OnDisconnected: func(err error, _ time.Duration) { a.Disconnected <- err },
	}
	if o.Mod != nil {
		o.Mod(&opt)
	}
	finished := make(chan struct{})
	go func() { a.Done <- tunnel.Run(ctx, opt); close(finished) }()
	a.Stop = func() { cancel(); <-finished }
	g.TB.Cleanup(a.Stop)
	select {
	case a.URL = <-a.Connected:
	case err := <-a.Done:
		return nil, err
	case <-time.After(10 * time.Second):
		return nil, fmt.Errorf("agent did not connect")
	}
	u, err := url.Parse(a.URL)
	check(g.TB, err)
	a.Host = u.Hostname()
	a.Name = a.Host[:len(a.Host)-len(Domain)-1]
	return a, nil
}

func (g *Gateway) Agent(o AgentOptions) *Agent {
	g.TB.Helper()
	a, err := g.TryAgent(o)
	check(g.TB, err)
	return a
}

// Expose runs handler as a local application behind a new public tunnel.
func (g *Gateway) Expose(h http.Handler) *Agent {
	g.TB.Helper()
	key, _ := g.NewKey("alice")
	return g.Agent(AgentOptions{Key: key, Port: App(g.TB, h), Public: true})
}

// App runs a local application and returns its port.
func App(tb testing.TB, h http.Handler) int {
	s := httptest.NewServer(h)
	tb.Cleanup(func() { s.CloseClientConnections(); s.Close() })
	return PortOf(s.Listener.Addr())
}

func PortOf(a net.Addr) int {
	_, p, _ := net.SplitHostPort(a.String())
	n, _ := strconv.Atoi(p)
	return n
}

// Link is a TCP relay whose failures a test controls.
type Link struct {
	Addr   string
	target string
	mu     sync.Mutex
	conns  map[net.Conn]struct{}
	down   bool
	epoch  int // connections from before the last freeze stay dead
	frozen int // epochs up to this one are frozen
	thaw   chan struct{}
}

func (g *Gateway) Link() *Link {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	check(g.TB, err)
	l := &Link{Addr: ln.Addr().String(), target: g.Addr, conns: map[net.Conn]struct{}{}, thaw: make(chan struct{})}
	g.TB.Cleanup(func() { ln.Close(); l.Cut() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go l.relay(c)
		}
	}()
	return l
}

func (l *Link) relay(c net.Conn) {
	l.mu.Lock()
	down := l.down
	l.mu.Unlock()
	if down {
		c.Close()
		return
	}
	s, err := net.Dial("tcp", l.target)
	if err != nil {
		c.Close()
		return
	}
	l.mu.Lock()
	l.conns[c], l.conns[s] = struct{}{}, struct{}{}
	epoch := l.epoch
	l.mu.Unlock()
	pipe := func(dst, src net.Conn) {
		buf := make([]byte, 32<<10)
		for {
			n, err := src.Read(buf)
			l.mu.Lock()
			frozen, thaw := epoch < l.frozen, l.thaw
			l.mu.Unlock()
			if frozen {
				<-thaw
			}
			if n > 0 {
				if _, werr := dst.Write(buf[:n]); werr != nil {
					err = werr
				}
			}
			if err != nil {
				dst.Close()
				src.Close()
				return
			}
		}
	}
	go pipe(s, c)
	pipe(c, s)
}

// Cut closes every connection and, until Restore, refuses new ones.
func (l *Link) Cut() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.down = true
	for c := range l.conns {
		c.Close()
	}
	l.conns = map[net.Conn]struct{}{}
	close(l.thaw)
	l.thaw = make(chan struct{})
}

// Freeze silently stops delivery, like a laptop that lost its network. New
// connections hang too, until Thaw.
func (l *Link) Freeze() { l.mu.Lock(); l.frozen = l.epoch + 1; l.mu.Unlock() }

// Thaw lets new connections work again. The frozen ones never recover, as
// after a change of network.
func (l *Link) Thaw() { l.mu.Lock(); l.epoch++; l.mu.Unlock() }

func (l *Link) Restore() { l.mu.Lock(); l.down = false; l.mu.Unlock() }

// Body reads and closes a response body.
func Body(tb testing.TB, r *http.Response) string {
	tb.Helper()
	defer r.Body.Close()
	b, err := io.ReadAll(r.Body)
	check(tb, err)
	return string(b)
}
