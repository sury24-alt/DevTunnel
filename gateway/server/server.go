// Package server wires the gateway together: the agent API on the base
// domain, and tunnel traffic on its subdomains.
package server

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"

	"github.com/sury24-alt/devtunnel/gateway/connections"
	"github.com/sury24-alt/devtunnel/gateway/controlplane"
	"github.com/sury24-alt/devtunnel/gateway/metrics"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
	"github.com/sury24-alt/devtunnel/gateway/proxy"
	"github.com/sury24-alt/devtunnel/gateway/routing"
	"github.com/sury24-alt/devtunnel/gateway/security"
)

type Config struct {
	// PublicURL is the base address, e.g. https://devtunnel.example. Tunnels
	// are served on its direct subdomains.
	PublicURL string
	Region    string
	// TrustedProxies may set X-Forwarded-For and X-Forwarded-Proto.
	TrustedProxies []netip.Prefix

	MaxTunnelsPerUser int
	MaxTunnels        int
	MaxStreams        int
	TunnelRate        float64 // requests per second per tunnel
	TunnelBurst       int
	APIRate           float64 // agent API requests per second per client IP
	APIBurst          int
	ResponseTimeout   time.Duration
	PingInterval      time.Duration
	KeyReload         time.Duration

	// Control replaces Keys and Names. Without it the gateway is standalone.
	Control *controlplane.Client
	Keys    *security.KeyStore
	Names   *security.NameStore
	Signer  *security.Signer
	Metrics *metrics.Metrics // may be nil
	Log     *slog.Logger
}

type Server struct {
	cfg    Config
	base   *url.URL
	domain string
	reg    *connections.Registry
	apiLim *security.IPLimiter
	public http.Handler
	api    http.Handler
	link   *controlplane.Link // nil when standalone
}

func orDefault[T comparable](v *T, d T) {
	var zero T
	if *v == zero {
		*v = d
	}
}

func New(cfg Config) (*Server, error) {
	u, err := url.Parse(cfg.PublicURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || strings.Trim(u.Path, "/") != "" {
		return nil, fmt.Errorf("public URL %q must look like https://devtunnel.example", cfg.PublicURL)
	}
	u.Path = ""
	orDefault(&cfg.MaxTunnelsPerUser, 10)
	orDefault(&cfg.MaxTunnels, 1000)
	orDefault(&cfg.MaxStreams, protocol.DefaultMaxStreams)
	orDefault(&cfg.TunnelRate, 100)
	orDefault(&cfg.TunnelBurst, 200)
	orDefault(&cfg.APIRate, 2)
	orDefault(&cfg.APIBurst, 30)
	orDefault(&cfg.ResponseTimeout, time.Minute)
	orDefault(&cfg.PingInterval, protocol.DefaultPing)
	orDefault(&cfg.KeyReload, 2*time.Second)
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.DiscardHandler)
	}
	s := &Server{
		cfg: cfg, base: u, domain: routing.Hostname(u.Host),
		reg:    connections.NewRegistry(cfg.MaxTunnelsPerUser, cfg.MaxTunnels),
		apiLim: security.NewIPLimiter(rate.Limit(cfg.APIRate), cfg.APIBurst),
	}
	p := &proxy.Proxy{Registry: s.reg, Signer: cfg.Signer, BaseDomain: s.domain, ResponseTimeout: cfg.ResponseTimeout, Metrics: cfg.Metrics, Log: cfg.Log}
	cfg.Metrics.Tunnels(s.reg.Len)
	if cfg.Control != nil {
		s.link = controlplane.NewLink(cfg.Control, s.reg, cfg.Metrics, cfg.Log)
		p.Workspaces, p.Traffic, p.Inspector, p.Lab = s.link.Workspaces, s.link.Traffic, s.link.Inspector, s.link.Lab
		p.Recordings = cfg.Control.Forward(s.clientIP)
	}
	s.public = p.Handler(s.client)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "tunnels": s.reg.Len()})
	})
	if s.link != nil {
		forward := cfg.Control.Forward(s.clientIP)
		h := func(w http.ResponseWriter, r *http.Request) {
			if !s.throttled(w, r) {
				r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
				forward.ServeHTTP(w, r)
			}
		}
		mux.HandleFunc("GET /agent/v1/whoami", h)
		mux.HandleFunc("POST /agent/v1/tunnel-tokens", h)
		mux.HandleFunc("POST /agent/v1/access-links", h)
	} else {
		mux.HandleFunc("GET /agent/v1/whoami", s.withKey(s.whoami))
		mux.HandleFunc("POST /agent/v1/tunnel-tokens", s.withKey(s.createTunnelToken))
		mux.HandleFunc("POST /agent/v1/access-links", s.withKey(s.createAccessLink))
	}
	mux.HandleFunc("GET /agent/v1/connect", s.connect)
	s.api = mux
	return s, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if s.base.Scheme == "https" {
		if _, https := s.client(r); https {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		}
	}
	if routing.Hostname(r.Host) == s.domain {
		s.api.ServeHTTP(w, r)
		return
	}
	s.public.ServeHTTP(w, r)
}

// client returns the visitor's address and whether they connected over
// HTTPS, believing forwarding headers only from trusted proxies.
func (s *Server) client(r *http.Request) (netip.Addr, bool) {
	https := r.TLS != nil
	ap, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return netip.IPv4Unspecified(), https
	}
	addr := ap.Addr().Unmap()
	if !s.trusted(addr) {
		return addr, https
	}
	if proto := r.Header.Get("X-Forwarded-Proto"); proto != "" {
		https = proto == "https"
	}
	// Walk from the nearest hop outwards; the first untrusted one is real.
	hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(hops) - 1; i >= 0 && s.trusted(addr); i-- {
		a, err := netip.ParseAddr(strings.TrimSpace(hops[i]))
		if err != nil {
			break
		}
		addr = a.Unmap()
	}
	return addr, https
}

func (s *Server) clientIP(r *http.Request) string {
	a, _ := s.client(r)
	return a.String()
}

func (s *Server) trusted(a netip.Addr) bool {
	for _, p := range s.cfg.TrustedProxies {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

func (s *Server) tunnelURL(name string) *url.URL {
	u := *s.base
	u.Host = name + "." + s.base.Host
	return &u
}

func bearer(r *http.Request) string {
	scheme, tok, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if !strings.EqualFold(scheme, "bearer") {
		return ""
	}
	return tok
}

func (s *Server) throttled(w http.ResponseWriter, r *http.Request) bool {
	addr, _ := s.client(r)
	if s.apiLim.Allow(addr) {
		return false
	}
	w.Header().Set("Retry-After", "1")
	apiError(w, http.StatusTooManyRequests, "too many requests")
	return true
}

func (s *Server) withKey(next func(http.ResponseWriter, *http.Request, security.Key)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.throttled(w, r) {
			return
		}
		k, err := s.cfg.Keys.Verify(bearer(r))
		if err != nil {
			apiError(w, http.StatusUnauthorized, err.Error())
			return
		}
		next(w, r, k)
	}
}

func (s *Server) whoami(w http.ResponseWriter, _ *http.Request, k security.Key) {
	writeJSON(w, http.StatusOK, map[string]string{"user": k.User, "key_id": k.ID})
}

func (s *Server) createTunnelToken(w http.ResponseWriter, r *http.Request, k security.Key) {
	var req struct {
		Name   string `json:"name"`
		Public bool   `json:"public"`
	}
	if !readBody(w, r, &req) {
		return
	}
	switch {
	case req.Name == "":
		req.Name = routing.GenerateName()
	case !routing.ValidName(req.Name):
		apiError(w, http.StatusBadRequest, "name must be 3 to 50 lower-case letters, digits or single hyphens, and not a reserved word")
		return
	case !routing.IsGenerated(req.Name):
		if err := s.cfg.Names.Claim(req.Name, k.User); err != nil {
			code := http.StatusInternalServerError
			if errors.Is(err, security.ErrNameTaken) || errors.Is(err, security.ErrNameQuota) {
				code = http.StatusForbidden
			} else {
				s.cfg.Log.Error("cannot save name reservation", "error", err)
				err = errors.New("internal error")
			}
			apiError(w, code, err.Error())
			return
		}
	}
	tok, exp, err := s.cfg.Signer.Connect(k.User, k.ID, req.Name, req.Public)
	if err != nil {
		apiError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": tok, "name": req.Name, "expires_at": exp})
}

func (s *Server) createAccessLink(w http.ResponseWriter, r *http.Request, k security.Key) {
	var req struct {
		Name       string `json:"name"`
		TTLSeconds int64  `json:"ttl_seconds"`
	}
	if !readBody(w, r, &req) {
		return
	}
	if req.TTLSeconds < 1 || req.TTLSeconds > int64(security.MaxVisitTTL/time.Second) {
		apiError(w, http.StatusBadRequest, "link lifetime must be between 1 second and 7 days")
		return
	}
	t := s.reg.Lookup(req.Name)
	if t == nil || t.User != k.User {
		apiError(w, http.StatusNotFound, "you have no connected tunnel with this name")
		return
	}
	tok, exp, err := s.cfg.Signer.Visit(k.User, req.Name, time.Duration(req.TTLSeconds)*time.Second)
	if err != nil {
		apiError(w, http.StatusInternalServerError, "internal error")
		return
	}
	u := s.tunnelURL(req.Name)
	u.Path = "/"
	u.RawQuery = proxy.AccessParam + "=" + tok
	writeJSON(w, http.StatusOK, map[string]any{"url": u.String(), "token": tok, "expires_at": exp})
}

func (s *Server) connect(w http.ResponseWriter, r *http.Request) {
	if s.throttled(w, r) {
		return
	}
	claims, err := s.cfg.Signer.VerifyConnect(bearer(r))
	if err != nil || !s.mayConnect(claims) {
		apiError(w, http.StatusUnauthorized, security.ErrBadToken.Error())
		return
	}
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{protocol.Subprotocol}})
	if err != nil {
		return // Accept has replied
	}
	defer ws.CloseNow()
	if ws.Subprotocol() != protocol.Subprotocol {
		ws.Close(protocol.CloseBadHandshake, "unsupported protocol version")
		return
	}
	// The connection is hijacked, so r.Context() no longer tracks it.
	ctx := context.Background()
	var hello protocol.Hello
	if err := protocol.ReadControl(ctx, ws, protocol.FrameHello, &hello); err != nil || hello.InstanceID == "" {
		ws.Close(protocol.CloseBadHandshake, "bad hello")
		return
	}
	if hello.Public && !claims.AllowPublic {
		ws.Close(protocol.CloseForbidden, "token does not allow a public tunnel")
		return
	}
	// Information only, but it is passed on, so keep it reasonable.
	if hello.LocalPort < 0 || hello.LocalPort > 65535 {
		hello.LocalPort = 0
	}
	hello.Version = hello.Version[:min(len(hello.Version), 64)]
	t := &connections.Tunnel{
		Name: claims.Tunnel, User: claims.Subject, KeyID: claims.KeyID,
		ID: rand.Text(), TunnelID: claims.TunnelID, LocalPort: hello.LocalPort, Version: hello.Version,
		InstanceID: hello.InstanceID, Public: hello.Public, Since: time.Now(),
		Session: protocol.NewSession(ws, protocol.Config{MaxStreams: s.cfg.MaxStreams, PingInterval: s.cfg.PingInterval}),
		Limiter: rate.NewLimiter(rate.Limit(s.cfg.TunnelRate), s.cfg.TunnelBurst),
	}
	if err := s.reg.Add(t); err != nil {
		code := protocol.CloseConflict
		if errors.Is(err, connections.ErrQuota) {
			code = protocol.CloseQuota
		}
		ws.Close(code, err.Error())
		return
	}
	defer func() {
		s.reg.Remove(t)
		if s.link != nil {
			s.link.Kick()
		}
	}()
	defer t.SetReady() // on failure, waiting requests get an error at once
	// Checked again after Add so that a concurrent revocation cannot miss it.
	// With a control plane, the next sync covers this tunnel and ends it.
	if !s.mayConnect(claims) {
		ws.Close(protocol.CloseRevoked, "API key revoked")
		return
	}
	err = protocol.SendControl(ctx, ws, protocol.FrameWelcome, protocol.Welcome{
		PublicURL: s.tunnelURL(t.Name).String(), Region: s.cfg.Region,
	})
	if err != nil {
		return
	}
	log := s.cfg.Log.With("tunnel", t.Name, "user", t.User, "key_id", t.KeyID)
	log.Info("tunnel connected", "public", t.Public, "agent_version", hello.Version)
	t.SetReady()
	s.cfg.Metrics.TunnelConnected()
	if s.link != nil {
		s.link.Kick()
	}
	err = t.Session.Run(ctx)
	log.Info("tunnel disconnected", "after", time.Since(t.Since).Round(time.Millisecond).String(), "reason", err)
}

// mayConnect checks a key again when its token is used. A control plane
// checked it when issuing the token, at most 2 minutes ago.
func (s *Server) mayConnect(c *security.ConnectClaims) bool {
	if s.link != nil {
		return c.TunnelID != ""
	}
	return s.cfg.Keys.Active(c.KeyID)
}

// watchKeys applies changes made by the admin commands, ending the tunnels
// of revoked keys.
func (s *Server) watchKeys(ctx context.Context) {
	tick := time.NewTicker(s.cfg.KeyReload)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		if err := s.cfg.Keys.Reload(); err != nil {
			s.cfg.Log.Error("cannot reload API keys; keeping the previous ones", "error", err)
			continue
		}
		s.reg.CloseWhere(func(t *connections.Tunnel) bool { return !s.cfg.Keys.Active(t.KeyID) },
			protocol.CloseRevoked, "API key revoked")
	}
}

// Serve handles connections from ln until ctx is done. With tlsCfg nil it
// speaks plain HTTP.
func (s *Server) Serve(ctx context.Context, ln net.Listener, tlsCfg *tls.Config) error {
	hs := &http.Server{
		Handler: s, TLSConfig: tlsCfg,
		// No read or write timeout: streaming responses and uploads may
		// legitimately take hours.
		ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute,
		MaxHeaderBytes: 64 << 10,
		ErrorLog:       slog.NewLogLogger(s.cfg.Log.Handler(), slog.LevelDebug),
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if s.link != nil {
		stopped := make(chan struct{})
		go func() { defer close(stopped); s.link.Run(ctx) }()
		defer func() { cancel(); <-stopped; s.link.Finish(); s.link.Lab.Close() }()
	} else {
		go s.watchKeys(ctx)
	}
	done := make(chan error, 1)
	go func() {
		if tlsCfg != nil {
			done <- hs.ServeTLS(ln, "", "")
		} else {
			done <- hs.Serve(ln)
		}
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
	}
	// Let running requests finish, then drop the tunnels.
	sctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	err := hs.Shutdown(sctx)
	s.reg.CloseWhere(func(*connections.Tunnel) bool { return true }, websocket.StatusGoingAway, "gateway is restarting")
	if errors.Is(err, context.DeadlineExceeded) {
		return hs.Close()
	}
	return err
}

// RedirectHandler sends plain-HTTP visitors to HTTPS.
func (s *Server) RedirectHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := routing.Hostname(r.Host)
		if host != s.domain {
			name, ok := routing.Subdomain(host, s.domain)
			if !ok || s.base.Scheme != "https" {
				http.NotFound(w, r)
				return
			}
			http.Redirect(w, r, s.tunnelURL(name).String()+r.URL.RequestURI(), http.StatusPermanentRedirect)
			return
		}
		http.Redirect(w, r, s.base.String()+r.URL.RequestURI(), http.StatusPermanentRedirect)
	})
}

func readBody(w http.ResponseWriter, r *http.Request, v any) bool {
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(v)
	if err != nil && !errors.Is(err, io.EOF) {
		apiError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func apiError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}
