// Package proxy forwards public HTTP requests to agents.
package proxy

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/sury24-alt/devtunnel/gateway/connections"
	"github.com/sury24-alt/devtunnel/gateway/inspect"
	"github.com/sury24-alt/devtunnel/gateway/lab"
	"github.com/sury24-alt/devtunnel/gateway/metrics"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
	"github.com/sury24-alt/devtunnel/gateway/recorder"
	"github.com/sury24-alt/devtunnel/gateway/routing"
	"github.com/sury24-alt/devtunnel/gateway/security"
)

const (
	// AccessParam carries an access token in a shared link.
	AccessParam = "__devtunnel_access"
	// AccessHeader carries an access token from API clients.
	AccessHeader = "X-Devtunnel-Access"
	// ReplayHeader marks a request that the control plane's worker repeats.
	ReplayHeader = "X-Devtunnel-Replay"

	cookieSecure   = "__Host-devtunnel_access"
	cookieInsecure = "devtunnel_access" // plain-HTTP development only
)

type Proxy struct {
	Registry        *connections.Registry
	Workspaces      *routing.Workspaces  // nil without a control plane
	Traffic         *connections.Traffic // nil without a control plane
	Inspector       *inspect.Inspector   // nil without a control plane
	Lab             *lab.Lab             // nil without a control plane
	Recordings      http.Handler         // the recorder's API; nil without a control plane
	Metrics         *metrics.Metrics     // may be nil
	Signer          *security.Signer
	BaseDomain      string
	ResponseTimeout time.Duration
	Log             *slog.Logger
}

type ctxKey struct{}

type exchange struct {
	tunnel *connections.Tunnel
	client netip.Addr
	https  bool
	prefix string // to remove from the path
	start  time.Time
	// inject is set for a page that needs the bug recorder.
	inject  bool
	capture *inspect.Capture
	fault   *lab.Active // to apply to this request, or nil
	// uploaded is set once the request body has been read to the end.
	uploaded atomic.Bool
}

var errResponseTimeout = errors.New("timed out waiting for the local application")

// Handler returns the public request handler. Client and https describe the
// real visitor, after any trusted reverse proxy.
func (p *Proxy) Handler(client func(*http.Request) (addr netip.Addr, https bool)) http.Handler {
	rp := &httputil.ReverseProxy{
		Rewrite:        p.rewrite,
		Transport:      http.RoundTripper(p),
		FlushInterval:  -1, // forward every chunk at once: SSE, streaming SSR
		ModifyResponse: p.modifyResponse,
		ErrorHandler:   p.handleError,
		ErrorLog:       slog.NewLogLogger(p.Log.Handler(), slog.LevelDebug),
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer p.Metrics.Begin()()
		if r.Method == http.MethodConnect || !strings.HasPrefix(r.URL.Path, "/") {
			p.fail(w, http.StatusBadRequest, "Unsupported request.")
			return
		}
		name, ok := routing.Subdomain(r.Host, p.BaseDomain)
		var t *connections.Tunnel
		var ws *routing.Workspace
		if ok {
			if t = p.Registry.Lookup(name); t == nil {
				ws = p.Workspaces.Lookup(name)
			}
		}
		addr, https := client(r)
		prefix, owner := "", ""
		switch {
		case t != nil:
			if !t.Public && !p.authorize(w, r, https, t.User, func(tok string) (*security.VisitClaims, error) {
				return p.Signer.VerifyVisit(tok, t.User, t.Name)
			}) {
				return
			}
			owner = t.User
		case ws != nil:
			if !ws.Public && !p.authorize(w, r, https, ws.ID, func(tok string) (*security.VisitClaims, error) {
				return p.Signer.VerifyWorkspaceVisit(tok, ws.ID, ws.Slug)
			}) {
				return
			}
			owner = ws.ID
			if p.recording(w, r, https, owner, name) {
				return
			}
			route := ws.Match(r.URL.EscapedPath())
			if route == nil {
				p.fail(w, http.StatusNotFound, "This workspace has no route for this path.")
				return
			}
			// The owner is checked because the name may have changed hands
			// since the routes were last fetched.
			if t = p.Registry.Lookup(route.Tunnel); t == nil || t.User != ws.ID {
				p.fail(w, http.StatusServiceUnavailable, "The service behind this path is not connected right now.")
				return
			}
			if route.StripPrefix && route.PathPrefix != "/" {
				prefix = route.PathPrefix
			}
		default:
			p.fail(w, http.StatusNotFound, "No tunnel is connected at this address.")
			return
		}
		// For a workspace this was done before matching the route.
		if ws == nil && p.recording(w, r, https, owner, name) {
			return
		}
		if !t.Limiter.Allow() {
			w.Header().Set("Retry-After", "1")
			p.fail(w, http.StatusTooManyRequests, "This tunnel is receiving too many requests.")
			return
		}
		select {
		case <-t.Ready():
		case <-r.Context().Done():
			return
		}
		ex := &exchange{tunnel: t, client: addr, https: https, prefix: prefix, start: time.Now()}
		recordingID := ""
		if c := p.recordClaims(r, https, owner, name); c != nil {
			ex.inject = recorder.IsPage(r)
			if on, err := r.Cookie(cookieRecording); err == nil && on.Value == "1" {
				recordingID = c.RecordingID
			}
		}
		replayID := ""
		if tok := r.Header.Get(ReplayHeader); tok != "" {
			if c, err := p.Signer.VerifyReplay(tok, owner, name); err == nil {
				replayID = c.ReplayID
			}
		}
		ex.capture = p.Inspector.Begin(r, t.User, t.TunnelID, recordingID, replayID, name)
		if ex.fault = p.Lab.Pick(owner, name, r.URL.EscapedPath(), rand.IntN); ex.fault != nil {
			ex.capture.Fault(ex.fault.Kind)
			p.Metrics.Fault()
		}
		if r.ProtoMajor == 1 && hasBody(r) {
			// By default Go reads the rest of an HTTP/1 request before it
			// sends the response, which would hold back an application that
			// answers early, for example to refuse a large upload.
			rc := http.NewResponseController(w)
			_ = rc.EnableFullDuplex()
			defer func() {
				if !ex.uploaded.Load() {
					// Give the visitor a moment to read the response, then
					// stop waiting for the rest of the upload.
					_ = rc.Flush()
					_ = rc.SetReadDeadline(time.Now().Add(time.Second))
				}
			}()
		}
		rp.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, ex)))
	})
}

// authorize lets a visitor with a valid access token in, or writes the
// refusal.
func (p *Proxy) authorize(w http.ResponseWriter, r *http.Request, https bool, owner string, verify func(string) (*security.VisitClaims, error)) bool {
	valid := func(tok string) (*security.VisitClaims, bool) {
		if tok == "" {
			return nil, false
		}
		c, err := verify(tok)
		return c, err == nil
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		if tok := r.URL.Query().Get(AccessParam); tok != "" {
			if c, ok := valid(tok); ok {
				http.SetCookie(w, &http.Cookie{
					Name: cookieName(https), Value: tok, Path: "/", Expires: c.ExpiresAt.Time,
					HttpOnly: true, Secure: https, SameSite: http.SameSiteLaxMode,
				})
				// Redirect so that the token does not stay in the address
				// bar, in history or in Referer headers.
				w.Header().Set("Cache-Control", "no-store")
				w.Header().Set("Referrer-Policy", "no-referrer")
				w.Header().Set("Location", withoutParams(r.URL, AccessParam))
				w.WriteHeader(http.StatusSeeOther)
				return false
			}
		}
	}
	if _, ok := valid(r.Header.Get(AccessHeader)); ok {
		return true
	}
	for _, c := range r.CookiesNamed(cookieName(https)) {
		if _, ok := valid(c.Value); ok {
			if p.fromForeignTunnel(r, owner) {
				p.fail(w, http.StatusForbidden, "Another tunnel's page may not send this request.")
				return false
			}
			return true
		}
	}
	p.fail(w, http.StatusUnauthorized, "This address is private. Ask its owner for an access link.")
	return false
}

// fromForeignTunnel reports whether the page of a stranger's tunnel sent a
// request that could change something or open a WebSocket. All tunnels are the
// same "site" to a browser, so SameSite does not keep the visitor's cookie out
// of it. Tunnels of one owner may work together.
func (p *Proxy) fromForeignTunnel(r *http.Request, owner string) bool {
	if (r.Method == http.MethodGet || r.Method == http.MethodHead) && r.Header.Get("Upgrade") == "" {
		return false
	}
	o, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || o.Host == "" {
		// "null", for example after Referrer-Policy: no-referrer.
		return r.Header.Get("Sec-Fetch-Site") == "same-site"
	}
	if strings.EqualFold(o.Host, r.Host) {
		return false
	}
	name, ok := routing.Subdomain(o.Host, p.BaseDomain)
	if !ok {
		return false // another site: the browser does not send the cookie
	}
	if t := p.Registry.Lookup(name); t != nil {
		return t.User != owner
	}
	ws := p.Workspaces.Lookup(name)
	return ws == nil || ws.ID != owner
}

func cookieName(https bool) string {
	if https {
		return cookieSecure
	}
	return cookieInsecure
}

func withoutParams(u *url.URL, names ...string) string {
	parts := strings.Split(u.RawQuery, "&")
	kept := parts[:0]
	for _, s := range parts {
		if k, _, _ := strings.Cut(s, "="); !slices.Contains(names, k) && s != "" {
			kept = append(kept, s)
		}
	}
	// A leading "//" or "/\" would make browsers treat the path as a host.
	loc := "/" + strings.TrimLeft(u.EscapedPath(), `/\`)
	if len(kept) > 0 {
		loc += "?" + strings.Join(kept, "&")
	}
	return loc
}

func (p *Proxy) rewrite(pr *httputil.ProxyRequest) {
	ex := pr.In.Context().Value(ctxKey{}).(*exchange)
	out := pr.Out
	out.URL.RawQuery = pr.In.URL.RawQuery // keep it byte for byte
	out.Host = pr.In.Host
	out.Header.Del("X-Forwarded-Prefix")
	if ex.prefix != "" {
		// The route matched the escaped path, so it starts with the prefix.
		rest := strings.TrimPrefix(out.URL.EscapedPath(), ex.prefix)
		if rest == "" {
			rest = "/"
		}
		out.URL.RawPath = rest
		out.URL.Path, _ = url.PathUnescape(rest) // it was parsed before
		// Lets the application build links that lead back to it.
		out.Header.Set("X-Forwarded-Prefix", ex.prefix)
	}
	// The gateway's credentials are none of the application's business.
	out.Header.Del(AccessHeader)
	out.Header.Del(ReplayHeader)
	stripCookies(out.Header)
	proto := "http"
	if ex.https {
		proto = "https"
	}
	out.Header.Del("X-Real-Ip")
	out.Header.Set("X-Forwarded-For", ex.client.String())
	out.Header.Set("X-Forwarded-Host", pr.In.Host)
	out.Header.Set("X-Forwarded-Proto", proto)
	if hasBody(out) {
		// An upgrade with a body cannot be told apart from upgraded data.
		out.Header.Del("Upgrade")
		out.Header.Del("Connection")
	}
	switch {
	case ex.inject:
		// The page must be readable here, and complete.
		out.Header.Set("Accept-Encoding", "identity")
		for _, k := range []string{"If-None-Match", "If-Modified-Since", "Range", "If-Range"} {
			out.Header.Del(k)
		}
	case ex.capture != nil && out.Header.Get("Accept-Encoding") != "":
		if strings.Contains(out.Header.Get("Accept-Encoding"), "gzip") {
			out.Header.Set("Accept-Encoding", "gzip")
		} else {
			out.Header.Set("Accept-Encoding", "identity")
		}
	}
	ex.capture.Request(out)
}

func stripCookies(h http.Header) {
	lines := h["Cookie"]
	if len(lines) == 0 {
		return
	}
	var kept []string
	for _, line := range lines {
		for part := range strings.SplitSeq(line, ";") {
			part = strings.TrimSpace(part)
			name, _, _ := strings.Cut(part, "=")
			if name = strings.TrimSpace(name); part != "" && !ownCookies[name] {
				kept = append(kept, part)
			}
		}
	}
	h.Del("Cookie")
	if len(kept) > 0 {
		h.Set("Cookie", strings.Join(kept, "; "))
	}
}

func (p *Proxy) modifyResponse(resp *http.Response) error {
	ex := resp.Request.Context().Value(ctxKey{}).(*exchange)
	// Measured until the response starts, so that long downloads and event
	// streams do not distort it.
	p.count(ex, resp.StatusCode)
	resp.Header.Set("X-Robots-Tag", "noindex, nofollow")
	// Without this, one tunnel could set cookies that browsers would send to
	// every other tunnel. Removing Domain keeps the cookie on its own host.
	cookies := resp.Header["Set-Cookie"]
	for i, c := range cookies {
		cookies[i] = p.confineCookie(c)
	}
	ex.capture.Response(resp)
	if ex.inject {
		recorder.Inject(resp)
	}
	return nil
}

// count leaves out requests that the network lab touched: they say nothing
// about the application.
func (p *Proxy) count(ex *exchange, status int) {
	if ex.fault != nil {
		return
	}
	took := time.Since(ex.start)
	p.Traffic.Record(ex.tunnel, status, took)
	p.Metrics.Response(status, took)
}

func (p *Proxy) confineCookie(c string) string {
	parts := strings.Split(c, ";")
	kept := parts[:1]
	for _, a := range parts[1:] {
		k, v, _ := strings.Cut(a, "=")
		if strings.EqualFold(strings.TrimSpace(k), "domain") {
			d := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(v), "."))
			if d == p.BaseDomain || strings.HasSuffix(p.BaseDomain, "."+d) {
				continue
			}
		}
		kept = append(kept, a)
	}
	return strings.Join(kept, ";")
}

func hasBody(r *http.Request) bool { return r.Body != nil && r.Body != http.NoBody }

// RoundTrip carries one request over the tunnel, through the network lab if a
// fault applies to it.
func (p *Proxy) RoundTrip(req *http.Request) (*http.Response, error) {
	ex := req.Context().Value(ctxKey{}).(*exchange)
	if ex.fault != nil {
		return p.Lab.RoundTrip(ex.fault, req, tunnelTransport{p})
	}
	return p.overTunnel(req)
}

type tunnelTransport struct{ p *Proxy }

func (t tunnelTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return t.p.overTunnel(req)
}

func (p *Proxy) overTunnel(req *http.Request) (*http.Response, error) {
	ctx := req.Context()
	ex := ctx.Value(ctxKey{}).(*exchange)
	length := req.ContentLength
	if !hasBody(req) {
		length = 0
	} else if length == 0 {
		length = -1
	}
	st, err := ex.tunnel.Session.Open(&protocol.RequestHead{
		Method: req.Method, Path: req.URL.RequestURI(), Host: req.Host,
		ContentLength: length, Header: req.Header,
	})
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { st.Reset(protocol.ResetCancel) })
	abandon := func() { stop(); st.Close() }

	upgrade := req.Header.Get("Upgrade") != ""
	sent := make(chan struct{})
	switch {
	case hasBody(req):
		go func() {
			defer close(sent)
			defer req.Body.Close()
			if _, err := io.Copy(struct{ io.Writer }{st}, req.Body); err != nil {
				st.Reset(protocol.ResetCancel)
				return
			}
			ex.uploaded.Store(true)
			_ = st.CloseWrite()
		}()
	case upgrade:
		close(sent) // the sending side stays open for the upgraded protocol
	default:
		_ = st.CloseWrite()
		close(sent)
	}

	head, err := p.waitResponse(ctx, st, sent)
	if err != nil {
		abandon()
		return nil, err
	}
	resp := &http.Response{
		StatusCode: head.Status, Status: http.StatusText(head.Status),
		Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: head.Header, ContentLength: head.ContentLength, Request: req,
	}
	body := &responseBody{st: st, stop: stop, resp: resp}
	if head.Status == http.StatusSwitchingProtocols {
		if !upgrade {
			abandon()
			return nil, errors.New("application switched protocols without being asked")
		}
		resp.Body = &upgradedBody{body}
		return resp, nil
	}
	if upgrade && !hasBody(req) {
		_ = st.CloseWrite()
	}
	resp.Body = body
	return resp, nil
}

// waitResponse applies the timeout only once the request has been sent, so a
// slow upload is not mistaken for a slow application.
func (p *Proxy) waitResponse(ctx context.Context, st *protocol.Stream, sent <-chan struct{}) (*protocol.ResponseHead, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	go func() {
		select {
		case <-sent:
		case <-ctx.Done():
			return
		}
		t := time.NewTimer(p.ResponseTimeout)
		defer t.Stop()
		select {
		case <-t.C:
			cancel(errResponseTimeout)
		case <-ctx.Done():
		}
	}()
	return st.WaitResponse(ctx)
}

type responseBody struct {
	st   *protocol.Stream
	stop func() bool
	resp *http.Response
}

func (b *responseBody) Read(p []byte) (int, error) {
	n, err := b.st.Read(p)
	if err == io.EOF {
		b.resp.Trailer = b.st.Trailer()
	}
	return n, err
}

func (b *responseBody) Close() error {
	b.stop()
	return b.st.Close()
}

// upgradedBody is the two-way byte stream that follows a 101 response.
type upgradedBody struct{ *responseBody }

func (b *upgradedBody) Write(p []byte) (int, error) { return b.st.Write(p) }
func (b *upgradedBody) CloseWrite() error           { return b.st.CloseWrite() }

func (p *Proxy) handleError(w http.ResponseWriter, r *http.Request, err error) {
	ex := r.Context().Value(ctxKey{}).(*exchange)
	if r.Context().Err() != nil {
		ex.capture.Failed(0)
		return // the visitor left
	}
	if errors.Is(err, lab.ErrInjected) {
		// The visitor must see a broken connection, not an error page.
		ex.capture.Failed(0)
		panic(http.ErrAbortHandler)
	}
	code := http.StatusBadGateway
	defer func() { ex.capture.Failed(code) }()
	p.Log.Info("request failed", "tunnel", ex.tunnel.Name, "error", err)
	p.count(ex, http.StatusBadGateway)
	switch {
	case errors.Is(err, errResponseTimeout):
		code = http.StatusGatewayTimeout
		p.fail(w, code, "The local application did not respond in time.")
	case errors.Is(err, protocol.ErrTooManyStreams):
		w.Header().Set("Retry-After", "1")
		code = http.StatusServiceUnavailable
		p.fail(w, code, "This tunnel is handling too many requests at once.")
	case errors.Is(err, protocol.ErrHeadTooLarge):
		code = http.StatusRequestHeaderFieldsTooLarge
		p.fail(w, code, "The request headers are too large.")
	default:
		p.fail(w, code, "The tunnel closed before the application responded.")
	}
}

// fail answers a request in the gateway's own name.
func (p *Proxy) fail(w http.ResponseWriter, code int, msg string) {
	p.Metrics.Refused(code)
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Devtunnel-Error", http.StatusText(code))
	w.WriteHeader(code)
	_, _ = io.WriteString(w, "DevTunnel: "+msg+"\n")
}
