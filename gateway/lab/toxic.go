package lab

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"
	"time"

	toxiproxy "github.com/Shopify/toxiproxy/v2"
	"github.com/rs/zerolog"
	zlog "github.com/rs/zerolog/log"
)

// A request that meets a network fault takes a detour over two loopback
// connections, with Toxiproxy between them:
//
//	gateway ──TCP──> Toxiproxy (one per fault) ──TCP──> inner server ──> tunnel
//
// Toxiproxy therefore works on real connections, and what it does to them
// reaches the visitor. The inner server accepts only requests that carry the
// single-use ID of a waiting detour.

// ErrInjected means that a fault ended the connection before a response.
var ErrInjected = errors.New("the network lab ended this connection")

const detourHeader = "X-Devtunnel-Detour"

func init() {
	// The bandwidth toxic logs to zerolog's global logger.
	zlog.Logger = zerolog.Nop()
}

type inner struct {
	server *http.Server
	addr   string
	toxi   *toxiproxy.ApiServer // only its logger and metrics are used; its API is not served

	mu      sync.Mutex
	waiting map[string]*detour
}

type detour struct {
	ctx  context.Context // the original request's, for its values
	next http.RoundTripper

	mu  sync.Mutex
	err error // why the tunnel itself failed
}

func newInner() (*inner, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	in := &inner{
		addr: ln.Addr().String(), waiting: map[string]*detour{},
		toxi: toxiproxy.NewServer(toxiproxy.NewMetricsContainer(nil), zerolog.Nop()),
	}
	in.server = &http.Server{
		Handler: in, ReadHeaderTimeout: time.Minute, MaxHeaderBytes: 128 << 10,
		ErrorLog: slog.NewLogLogger(slog.DiscardHandler, slog.LevelDebug),
	}
	go func() { _ = in.server.Serve(ln) }()
	return in, nil
}

func (in *inner) close() { _ = in.server.Close() }

func (in *inner) take(id string) *detour {
	in.mu.Lock()
	defer in.mu.Unlock()
	d := in.waiting[id]
	delete(in.waiting, id)
	return d
}

// bothContexts ends with the first and has the values of the second.
type bothContexts struct {
	context.Context
	values context.Context
}

func (c bothContexts) Value(k any) any {
	if v := c.values.Value(k); v != nil {
		return v
	}
	return c.Context.Value(k)
}

func (in *inner) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d := in.take(r.Header.Get(detourHeader))
	if d == nil {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if r.Body != nil && r.Body != http.NoBody {
		_ = http.NewResponseController(w).EnableFullDuplex()
	}
	rp := &httputil.ReverseProxy{
		FlushInterval: -1,
		Transport:     d.next,
		ErrorLog:      in.server.ErrorLog,
		Rewrite: func(pr *httputil.ProxyRequest) {
			// The gateway has already prepared the request, so undo what
			// ReverseProxy removes.
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			for _, k := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
				if v := pr.In.Header.Values(k); len(v) > 0 {
					pr.Out.Header[k] = v
				}
			}
			pr.Out.Header.Del(detourHeader)
		},
		ErrorHandler: func(_ http.ResponseWriter, _ *http.Request, err error) {
			if r.Context().Err() == nil { // else the fault or the visitor ended it
				d.mu.Lock()
				d.err = err
				d.mu.Unlock()
			}
			panic(http.ErrAbortHandler)
		},
	}
	rp.ServeHTTP(w, r.WithContext(bothContexts{r.Context(), d.ctx}))
}

// toxicProxy is one fault's Toxiproxy proxy.
type toxicProxy struct {
	in        *inner
	proxy     *toxiproxy.Proxy
	transport *http.Transport
	busy      sync.WaitGroup
	mu        sync.RWMutex // guards ended against busy.Add
	ended     bool
}

func (in *inner) newProxy(f Fault) (*toxicProxy, error) {
	s := f.Settings
	var kind, stream string
	var attributes map[string]int64
	switch f.Kind {
	case Latency:
		kind, stream, attributes = "latency", "downstream", map[string]int64{"latency": s.DelayMS, "jitter": s.JitterMS}
	case Bandwidth:
		kind, stream, attributes = "bandwidth", "downstream", map[string]int64{"rate": max(s.KBPerSec, 1)}
	case Timeout:
		// The application gets the request, but its answer is lost.
		kind, stream, attributes = "timeout", "downstream", map[string]int64{"timeout": max(s.AfterMS, 1)}
	case Reset:
		// Upstream: the application never gets the request.
		kind, stream, attributes = "reset_peer", "upstream", map[string]int64{"timeout": s.AfterMS}
	case Cut:
		kind, stream, attributes = "limit_data", "downstream", map[string]int64{"bytes": s.AfterBytes}
	default:
		return nil, fmt.Errorf("unknown kind %q", f.Kind)
	}
	p := toxiproxy.NewProxy(in.toxi, f.ID, "127.0.0.1:0", in.addr)
	if err := p.Start(); err != nil {
		return nil, err
	}
	b, _ := json.Marshal(map[string]any{"type": kind, "stream": stream, "attributes": attributes})
	if _, err := p.Toxics.AddToxicJson(bytes.NewReader(b)); err != nil {
		p.Stop()
		return nil, err
	}
	addr := p.Listen
	return &toxicProxy{in: in, proxy: p, transport: &http.Transport{
		// One connection per request, so that a fault hits exactly one. Unlike
		// DisableKeepAlives, this does not make the inner server hang up after
		// its answer, which would end a timeout fault at once.
		MaxIdleConnsPerHost: -1,
		DisableCompression:  true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "tcp", addr)
		},
	}}, nil
}

// end lets requests on their way finish undisturbed, then stops the proxy.
func (p *toxicProxy) end() {
	if p == nil {
		return
	}
	p.mu.Lock()
	if p.ended {
		p.mu.Unlock()
		return
	}
	p.ended = true
	p.mu.Unlock()
	go func() {
		p.proxy.Toxics.ResetToxics(context.Background())
		p.busy.Wait()
		p.proxy.Stop()
	}()
}

func (p *toxicProxy) roundTrip(req *http.Request, next http.RoundTripper) (*http.Response, error) {
	p.mu.RLock()
	if p.ended {
		p.mu.RUnlock()
		return next.RoundTrip(req)
	}
	p.busy.Add(1)
	p.mu.RUnlock()

	id, d := rand.Text(), &detour{ctx: req.Context(), next: next}
	p.in.mu.Lock()
	p.in.waiting[id] = d
	p.in.mu.Unlock()
	finished := sync.OnceFunc(func() {
		p.in.take(id)
		p.busy.Done()
	})

	out := req.Clone(req.Context())
	out.URL.Scheme, out.URL.Host = "http", p.proxy.Listen
	out.Header.Set(detourHeader, id)
	resp, err := p.transport.RoundTrip(out)
	if err != nil {
		finished()
		d.mu.Lock()
		defer d.mu.Unlock()
		switch {
		case req.Context().Err() != nil:
			return nil, req.Context().Err()
		case d.err != nil:
			return nil, d.err // the tunnel failed by itself
		}
		return nil, fmt.Errorf("%w: %w", ErrInjected, err)
	}
	resp.Request = req
	if rw, ok := resp.Body.(io.ReadWriteCloser); ok {
		resp.Body = &upgraded{rw, finished}
	} else {
		resp.Body = &body{resp.Body, finished}
	}
	return resp, nil
}

type body struct {
	io.ReadCloser
	finished func()
}

func (b *body) Close() error {
	defer b.finished()
	return b.ReadCloser.Close()
}

type upgraded struct {
	io.ReadWriteCloser
	finished func()
}

func (b *upgraded) Close() error {
	defer b.finished()
	return b.ReadWriteCloser.Close()
}
