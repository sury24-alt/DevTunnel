// Package security tests what the gateway must refuse.
package security

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/sury24-alt/devtunnel/agent/config"
	"github.com/sury24-alt/devtunnel/gateway/metrics"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
	"github.com/sury24-alt/devtunnel/gateway/routing"
	sec "github.com/sury24-alt/devtunnel/gateway/security"
	"github.com/sury24-alt/devtunnel/gateway/server"
	"github.com/sury24-alt/devtunnel/tests/harness"
)

const cookie = "__Host-devtunnel_access"

func echoHeaders(w http.ResponseWriter, r *http.Request) {
	fmt.Fprintf(w, "path=%s\n", r.RequestURI)
	_ = r.Header.Write(w)
}

func do(t *testing.T, c *http.Client, method, u string, h map[string]string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, u, nil)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range h {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	r, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { r.Body.Close() })
	return r
}

func private(t *testing.T, g *harness.Gateway, user, name string) *harness.Agent {
	key, _ := g.NewKey(user)
	return g.Agent(harness.AgentOptions{Key: key, Name: name, Port: harness.App(t, http.HandlerFunc(echoHeaders))})
}

func TestTunnelsArePrivateByDefault(t *testing.T) {
	g := harness.Start(t, nil)
	a := private(t, g, "alice", "")
	for _, m := range []string{"GET", "POST", "HEAD", "OPTIONS", "DELETE"} {
		if r := do(t, g.HTTP(""), m, a.URL, nil); r.StatusCode != 401 {
			t.Errorf("%s without a link: %d", m, r.StatusCode)
		}
	}
	_, resp, err := websocket.Dial(t.Context(), a.URL, &websocket.DialOptions{HTTPClient: g.HTTP("")})
	if err == nil || resp == nil || resp.StatusCode != 401 {
		t.Errorf("WebSocket without a link: %v", err)
	}
}

func TestAccessLink(t *testing.T) {
	g := harness.Start(t, nil)
	a := private(t, g, "alice", "")
	l, err := a.Auth.AccessLink(t.Context(), a.Name, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	c := g.HTTP("")
	r := do(t, c, "GET", strings.Replace(l.URL, "/?", "/page?a=1&", 1)+"&b=2", nil)
	if r.StatusCode != 303 || r.Header.Get("Location") != "/page?a=1&b=2" {
		t.Fatalf("%d to %q", r.StatusCode, r.Header.Get("Location"))
	}
	ck := r.Cookies()[0]
	if ck.Name != cookie || !ck.HttpOnly || !ck.Secure || ck.Domain != "" || ck.SameSite != http.SameSiteLaxMode {
		t.Errorf("cookie: %+v", ck)
	}
	// The application must see neither the cookie nor the header.
	r = do(t, c, "GET", a.URL+"/page", map[string]string{"Cookie": "app=1; " + cookie + "=" + ck.Value + "; other=2"})
	if b := harness.Body(t, r); r.StatusCode != 200 || strings.Contains(b, ck.Value) || !strings.Contains(b, "Cookie: app=1; other=2") {
		t.Errorf("%d %s", r.StatusCode, b)
	}
	r = do(t, c, "POST", a.URL, map[string]string{"X-DevTunnel-Access": l.Token})
	if b := harness.Body(t, r); r.StatusCode != 200 || strings.Contains(b, l.Token) {
		t.Errorf("%d %s", r.StatusCode, b)
	}
}

func TestAccessLinkRedirectStaysOnHost(t *testing.T) {
	g := harness.Start(t, nil)
	a := private(t, g, "alice", "")
	l, _ := a.Auth.AccessLink(t.Context(), a.Name, time.Hour)
	for _, p := range []string{"//evil.example/x", `/\evil.example/x`, "///evil.example"} {
		conn := g.Dial(a.Host)
		fmt.Fprintf(conn, "GET %s?__devtunnel_access=%s HTTP/1.1\r\nHost: %s\r\n\r\n", p, l.Token, a.Host)
		r, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatal(err)
		}
		base, _ := url.Parse(a.URL)
		to, err := base.Parse(r.Header.Get("Location"))
		if err != nil || to.Host != base.Host || strings.HasPrefix(r.Header.Get("Location"), "//") {
			t.Errorf("%s redirects to %q", p, r.Header.Get("Location"))
		}
	}
}

func TestTokensThatMustNotWork(t *testing.T) {
	g := harness.Start(t, nil)
	a := private(t, g, "alice", "alice-app")
	b := private(t, g, "bob", "bob-app")
	mine, _, _ := g.Signer.Visit("alice", a.Name, time.Hour)
	expired, _, _ := g.Signer.Visit("alice", a.Name, -time.Second)
	bobs, _, _ := g.Signer.Visit("bob", b.Name, time.Hour)
	previousOwner, _, _ := g.Signer.Visit("bob", a.Name, time.Hour)
	connect, _, _ := g.Signer.Connect("alice", "k", a.Name, true)
	otherSigner, _ := sec.NewSigner([]byte(strings.Repeat("x", 32)))
	forged, _, _ := otherSigner.Visit("alice", a.Name, time.Hour)
	claims := &sec.VisitClaims{Tunnel: a.Name, RegisteredClaims: jwt.RegisteredClaims{Issuer: "devtunnel", Subject: "alice",
		Audience: jwt.ClaimStrings{"devtunnel-visit"}, ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))}}
	unsigned, _ := jwt.NewWithClaims(jwt.SigningMethodNone, claims).SignedString(jwt.UnsafeAllowNoneSignatureType)
	c := g.HTTP("")
	status := func(tok string) int {
		return do(t, c, "GET", a.URL, map[string]string{"X-DevTunnel-Access": tok}).StatusCode
	}
	if s := status(mine); s != 200 {
		t.Fatalf("valid token refused: %d", s)
	}
	for name, tok := range map[string]string{
		"expired": expired, "another tunnel's": bobs, "a previous owner's": previousOwner, "an agent": connect,
		"forged": forged, "unsigned": unsigned, "truncated": mine[:len(mine)-4], "garbage": "a.b.c",
	} {
		if s := status(tok); s != 401 {
			t.Errorf("%s token: %d", name, s)
		}
	}
}

func TestAgentAPIRequiresCredentials(t *testing.T) {
	g := harness.Start(t, nil)
	key, id := g.NewKey("alice")
	visit, _, _ := g.Signer.Visit("alice", "x", time.Hour)
	c := g.HTTP("")
	for name, k := range map[string]string{
		"none": "", "wrong secret": "dtk_" + id + "_AAAA", "unknown id": strings.Replace(key, id, "000000000000", 1),
		"no secret": "dtk_" + id + "_", "malformed": "dtk", "visit token": visit,
	} {
		for _, ep := range [][2]string{{"GET", "/agent/v1/whoami"}, {"POST", "/agent/v1/tunnel-tokens"}, {"POST", "/agent/v1/access-links"}, {"GET", "/agent/v1/connect"}} {
			if r := do(t, c, ep[0], g.Base+ep[1], map[string]string{"Authorization": "Bearer " + k}); r.StatusCode != 401 {
				t.Errorf("%s with %s key: %d", ep[1], name, r.StatusCode)
			}
		}
	}
}

func TestAgentCannotExceedItsToken(t *testing.T) {
	g := harness.Start(t, nil)
	key, _ := g.NewKey("alice")
	ac := g.Auth(key, "")
	tok, err := ac.TunnelToken(t.Context(), "demo", false)
	if err != nil {
		t.Fatal(err)
	}
	ws, _, err := websocket.Dial(t.Context(), g.Base+"/agent/v1/connect", &websocket.DialOptions{
		HTTPClient: g.HTTP(""), Subprotocols: []string{protocol.Subprotocol}, HTTPHeader: http.Header{"Authorization": {"Bearer " + tok.Token}}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	_ = protocol.SendControl(t.Context(), ws, protocol.FrameHello, protocol.Hello{InstanceID: "i", Public: true})
	_, _, err = ws.Read(t.Context())
	if websocket.CloseStatus(err) != protocol.CloseForbidden {
		t.Errorf("private token opened a public tunnel: %v", err)
	}
}

func TestUsersCannotLinkToEachOthersTunnels(t *testing.T) {
	g := harness.Start(t, nil)
	a := private(t, g, "alice", "alice-app")
	bob, _ := g.NewKey("bob")
	if l, err := g.Auth(bob, "").AccessLink(t.Context(), a.Name, time.Hour); err == nil {
		t.Errorf("bob got %s", l.URL)
	}
	if _, err := a.Auth.AccessLink(t.Context(), a.Name, 8*24*time.Hour); err == nil {
		t.Error("over-long link accepted")
	}
}

func TestRevokedKeyEndsTunnel(t *testing.T) {
	g := harness.Start(t, nil)
	key, id := g.NewKey("alice")
	a := g.Agent(harness.AgentOptions{Key: key, Port: harness.App(t, http.HandlerFunc(echoHeaders)), Public: true})
	if err := g.Keys.Revoke(id); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-a.Done: // the agent must give up rather than retry
		if !strings.Contains(err.Error(), "revoked") {
			t.Errorf("reason: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("tunnel survived revocation")
	}
	if r := do(t, g.HTTP(""), "GET", a.URL, nil); r.StatusCode != 404 {
		t.Errorf("still routable: %d", r.StatusCode)
	}
}

func TestInvalidNames(t *testing.T) {
	g := harness.Start(t, nil)
	key, _ := g.NewKey("alice")
	ac := g.Auth(key, "")
	for _, n := range []string{"www", "admin", "a", "UPPER", "a.b", "-ab", "ab-", "xn--e1afmkfd", "a_b", "a b", "../x", strings.Repeat("a", 64)} {
		if _, err := ac.TunnelToken(t.Context(), n, false); err == nil {
			t.Errorf("%q accepted", n)
		}
	}
}

func TestHostParsing(t *testing.T) {
	for host, want := range map[string]string{
		"demo.devtunnel.test": "demo", "DEMO.DevTunnel.Test.:443": "demo", "a.b.devtunnel.test": "",
		"devtunnel.test": "", ".devtunnel.test": "", "evildevtunnel.test": "", "demo.devtunnel.test.evil.example": "", "": "",
	} {
		if got, _ := routing.Subdomain(host, "devtunnel.test"); got != want {
			t.Errorf("%q: %q, want %q", host, got, want)
		}
	}
}

func TestForwardingHeadersCannotBeSpoofed(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(echoHeaders))
	b := harness.Body(t, do(t, g.HTTP(""), "GET", a.URL, map[string]string{
		"X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6", "Forwarded": "for=6.6.6.6", "X-Forwarded-Proto": "gopher", "X-Forwarded-Host": "evil.example"}))
	for _, bad := range []string{"6.6.6.6", "gopher", "evil.example"} {
		if strings.Contains(b, bad) {
			t.Errorf("application saw %q:\n%s", bad, b)
		}
	}
}

func TestTrustedProxyIsBelieved(t *testing.T) {
	g := harness.Start(t, func(c *server.Config) { c.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")} })
	a := g.Expose(http.HandlerFunc(echoHeaders))
	// The client forged the first hop; Nginx appended the real address.
	b := harness.Body(t, do(t, g.HTTP(""), "GET", a.URL, map[string]string{"X-Forwarded-For": "6.6.6.6, 203.0.113.9"}))
	if !strings.Contains(b, "X-Forwarded-For: 203.0.113.9\r\n") {
		t.Errorf("got:\n%s", b)
	}
}

func TestCookiesCannotSpanTunnels(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Set-Cookie", "a=1; Domain=.devtunnel.test; Path=/")
		w.Header().Add("Set-Cookie", "b=1; domain=devtunnel.test")
		w.Header().Add("Set-Cookie", "c=1; Path=/")
	}))
	for _, c := range do(t, g.HTTP(""), "GET", a.URL, nil).Header["Set-Cookie"] {
		if strings.Contains(strings.ToLower(c), "domain") {
			t.Errorf("shared cookie passed: %s", c)
		}
	}
}

func TestRequestSmugglingIsRefused(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		fmt.Fprintf(w, "%s %s %q", r.Method, r.RequestURI, b)
	}))
	for name, raw := range map[string]string{
		"two lengths":    "POST / HTTP/1.1\r\nHost: %s\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\nab",
		"obfuscated TE":  "POST / HTTP/1.1\r\nHost: %s\r\nTransfer-Encoding: xchunked\r\n\r\n0\r\n\r\n",
		"space in name":  "GET / HTTP/1.1\r\nHost: %s\r\nX-A : b\r\n\r\n",
		"duplicate host": "GET / HTTP/1.1\r\nHost: %s\r\nHost: other\r\n\r\n",
	} {
		conn := g.Dial(a.Host)
		fmt.Fprintf(conn, raw, a.Host)
		if r, err := http.ReadResponse(bufio.NewReader(conn), nil); err == nil && r.StatusCode < 400 {
			t.Errorf("%s: %d", name, r.StatusCode)
		}
	}
	// A request naming another destination still goes to the exposed port.
	conn := g.Dial(a.Host)
	fmt.Fprintf(conn, "GET http://169.254.169.254/latest HTTP/1.1\r\nHost: %s\r\n\r\n", a.Host)
	if r, err := http.ReadResponse(bufio.NewReader(conn), nil); err != nil || r.StatusCode != 404 {
		t.Errorf("absolute-form request: %v %v", r, err)
	}
}

func TestRateLimits(t *testing.T) {
	g := harness.Start(t, func(c *server.Config) { c.TunnelRate, c.TunnelBurst = 0.001, 5 })
	a := g.Expose(http.HandlerFunc(echoHeaders))
	c := g.HTTP("")
	limited := 0
	for range 10 {
		if r := do(t, c, "GET", a.URL, nil); r.StatusCode == 429 {
			limited++
		}
	}
	if limited < 5 {
		t.Errorf("only %d of 10 limited after a burst of 5", limited)
	}

	g = harness.Start(t, func(c *server.Config) { c.APIRate, c.APIBurst = 0.001, 5 })
	last := 0
	for range 6 {
		last = do(t, g.HTTP(""), "GET", g.Base+"/agent/v1/whoami", nil).StatusCode
	}
	if last != 429 {
		t.Errorf("key guessing not limited: %d", last)
	}
}

func TestSecretsOnDisk(t *testing.T) {
	dir := t.TempDir()
	ks, _ := sec.OpenKeyStore(dir)
	secret, _, err := ks.Create("alice")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "keys.json"))
	if bytes.Contains(b, []byte(secret[strings.LastIndex(secret, "_")+1:])) {
		t.Error("API key stored in clear")
	}
	t.Setenv("DEVTUNNEL_CONFIG", filepath.Join(dir, "sub", "config.json"))
	if err := (&config.Config{Server: "https://x", APIKey: "k"}).Save(); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		return // files there inherit the access rules of the user's profile
	}
	for _, f := range []string{"keys.json", "sub/config.json"} {
		if fi, err := os.Stat(filepath.Join(dir, f)); err != nil || fi.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", f, fi.Mode(), err)
		}
	}
}

func TestCLIRefusesPlainHTTP(t *testing.T) {
	for s, ok := range map[string]bool{
		"devtunnel.example": true, "https://devtunnel.example": true, "http://localhost:8443": true, "http://127.0.0.1:1": true,
		"http://devtunnel.example": false, "ftp://x": false, "https://x/path": false, "http://localhost.evil.example": false,
	} {
		if _, err := config.NormalizeServer(s); (err == nil) != ok {
			t.Errorf("%s: %v", s, err)
		}
	}
}

func TestUntrustedCertificateIsRefused(t *testing.T) {
	fake := httptest.NewTLSServer(http.NotFoundHandler())
	defer fake.Close()
	g := harness.Start(t, nil)
	key, _ := g.NewKey("alice")
	if _, err := g.Auth(key, fake.Listener.Addr().String()).WhoAmI(context.Background()); err == nil || !strings.Contains(err.Error(), "certificate") {
		t.Errorf("API key sent to an impostor: %v", err)
	}
}

func TestOldTLSIsRefused(t *testing.T) {
	g := harness.Start(t, nil)
	c := g.HTTP("")
	tc := c.Transport.(*http.Transport).TLSClientConfig
	tc.MinVersion, tc.MaxVersion = 0x0301, 0x0302
	if _, err := c.Get(g.Base + "/healthz"); err == nil {
		t.Error("TLS 1.1 accepted")
	}
}

// hostileAgent connects without the CLI and answers every request with head.
func hostileAgent(t *testing.T, g *harness.Gateway, user, name string, head *protocol.ResponseHead) string {
	t.Helper()
	key, _ := g.NewKey(user)
	tok, err := g.Auth(key, "").TunnelToken(t.Context(), name, true)
	if err != nil {
		t.Fatal(err)
	}
	ws, _, err := websocket.Dial(t.Context(), g.Base+"/agent/v1/connect", &websocket.DialOptions{
		HTTPClient: g.HTTP(""), Subprotocols: []string{protocol.Subprotocol}, HTTPHeader: http.Header{"Authorization": {"Bearer " + tok.Token}}})
	if err != nil {
		t.Fatal(err)
	}
	var welcome protocol.Welcome
	if err := protocol.SendControl(t.Context(), ws, protocol.FrameHello, protocol.Hello{InstanceID: "i", Public: true}); err != nil {
		t.Fatal(err)
	}
	if err := protocol.ReadControl(t.Context(), ws, protocol.FrameWelcome, &welcome); err != nil {
		t.Fatal(err)
	}
	s := protocol.NewSession(ws, protocol.Config{Handler: func(st *protocol.Stream, _ *protocol.RequestHead) {
		_ = st.SendResponse(head)
		_ = st.CloseWrite()
		_, _ = io.Copy(io.Discard, st)
	}})
	go s.Run(context.Background())
	t.Cleanup(func() { s.Close(websocket.StatusNormalClosure, "") })
	return welcome.PublicURL
}

func TestHeaderSpellingDoesNotBypassRules(t *testing.T) {
	g := harness.Start(t, nil)
	u := hostileAgent(t, g, "mallory", "mallory-app", &protocol.ResponseHead{Status: 200, Header: http.Header{
		"set-cookie": {"a=1; Domain=devtunnel.test"}, "SET-COOKIE": {"b=1; Domain=.devtunnel.test"}, "x-robots-tag": {"all"}}})
	r := do(t, g.HTTP(""), "GET", u, nil)
	if len(r.Header["Set-Cookie"]) != 2 {
		t.Fatalf("cookies: %q", r.Header["Set-Cookie"])
	}
	for _, c := range r.Header["Set-Cookie"] {
		if strings.Contains(strings.ToLower(c), "domain") {
			t.Errorf("shared cookie passed: %s", c)
		}
	}
	if v := r.Header.Values("X-Robots-Tag"); len(v) != 1 || v[0] != "noindex, nofollow" {
		t.Errorf("X-Robots-Tag: %q", v)
	}
}

func TestOtherTunnelsCannotUseAVisitorsAccess(t *testing.T) {
	g := harness.Start(t, nil)
	victim := private(t, g, "alice", "alice-app")
	private(t, g, "alice", "alice-web")
	private(t, g, "mallory", "mallory-app")
	l, err := victim.Auth.AccessLink(t.Context(), victim.Name, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := strings.Cut(strings.TrimPrefix(g.Base, "https://"), ":")
	site := func(name string) string { return "https://" + name + "." + harness.Domain + ":" + port }
	c := g.HTTP("")
	for _, x := range []struct {
		name, method string
		header       map[string]string
		want         int
	}{
		{"own page", "POST", map[string]string{"Origin": site("alice-app"), "Sec-Fetch-Site": "same-origin"}, 200},
		{"own page without referrer", "POST", map[string]string{"Origin": "null", "Sec-Fetch-Site": "same-origin"}, 200},
		{"API client", "POST", nil, 200},
		{"same owner's tunnel", "POST", map[string]string{"Origin": site("alice-web"), "Sec-Fetch-Site": "same-site"}, 200},
		{"stranger's tunnel", "POST", map[string]string{"Origin": site("mallory-app"), "Sec-Fetch-Site": "same-site"}, 403},
		{"stranger without referrer", "POST", map[string]string{"Origin": "null", "Sec-Fetch-Site": "same-site"}, 403},
		{"tunnel that is gone", "DELETE", map[string]string{"Origin": site("gone")}, 403},
		{"link on a stranger's page", "GET", map[string]string{"Sec-Fetch-Site": "same-site"}, 200},
	} {
		h := map[string]string{"Cookie": cookie + "=" + l.Token}
		for k, v := range x.header {
			h[k] = v
		}
		if r := do(t, c, x.method, victim.URL, h); r.StatusCode != x.want {
			t.Errorf("%s: %d, want %d", x.name, r.StatusCode, x.want)
		}
	}
	// The one that matters most: a WebSocket's answers would be readable.
	_, resp, err := websocket.Dial(t.Context(), victim.URL, &websocket.DialOptions{HTTPClient: c,
		HTTPHeader: http.Header{"Cookie": {cookie + "=" + l.Token}, "Origin": {site("mallory-app")}}})
	if err == nil || resp == nil || resp.StatusCode != 403 {
		t.Errorf("WebSocket from a stranger's tunnel: %v", err)
	}
}

func TestMetricsNameNobody(t *testing.T) {
	m := metrics.New()
	g := harness.Start(t, func(c *server.Config) { c.Metrics = m })
	a := private(t, g, "alice", "secret-project")
	do(t, g.HTTP(""), "GET", a.URL+"/private/path", nil)
	l, _ := a.Auth.AccessLink(t.Context(), a.Name, time.Hour)
	do(t, g.HTTP(""), "GET", a.URL+"/private/path", map[string]string{"X-DevTunnel-Access": l.Token})
	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	for _, want := range []string{"devtunnel_gateway_tunnels 1", `devtunnel_gateway_responses_total{class="2xx"} 1`,
		`devtunnel_gateway_refused_total{code="401"} 1`, "devtunnel_gateway_response_seconds_count 1", "devtunnel_gateway_tunnel_connections_total 1"} {
		if !strings.Contains(w.Body.String(), want+"\n") {
			t.Errorf("missing: %s", want)
		}
	}
	for _, private := range []string{"alice", "secret-project", "/private/path", "127.0.0.1"} {
		if strings.Contains(w.Body.String(), private) {
			t.Errorf("metrics mention %q", private)
		}
	}
	// They have a listener of their own; the public address does not serve them.
	if r := do(t, g.HTTP(""), "GET", g.Base+"/metrics", nil); r.StatusCode != 404 {
		t.Errorf("public /metrics: %d", r.StatusCode)
	}
}
