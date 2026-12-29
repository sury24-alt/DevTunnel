package lab

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func fault(t *testing.T, id, text string) Fault {
	t.Helper()
	f := Fault{ID: id, WorkspaceID: "w", Host: "web", PathPrefix: "/", Percent: 100, TTLSeconds: 60}
	if err := json.Unmarshal([]byte(text), &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func always(int) int { return 0 }

// front sends every request through the lab, as gateway/proxy does.
func front(t *testing.T, l *Lab, app http.HandlerFunc) (string, *atomic.Int64) {
	t.Helper()
	var hits atomic.Int64
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		app(w, r)
	}))
	t.Cleanup(backend.Close)
	target, _ := url.Parse(backend.URL)
	rp := &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			pr.Out.Header.Set("X-Forwarded-For", "192.0.2.1")
		},
		Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			next := roundTrip(func(r *http.Request) (*http.Response, error) {
				r.URL.Scheme, r.URL.Host = "http", target.Host
				return http.DefaultTransport.RoundTrip(r)
			})
			if a := l.Pick("w", "web", r.URL.EscapedPath(), always); a != nil {
				return l.RoundTrip(a, r, next)
			}
			return next(r)
		}),
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			if errors.Is(err, ErrInjected) {
				panic(http.ErrAbortHandler)
			}
			w.WriteHeader(http.StatusBadGateway)
		},
	}
	s := httptest.NewServer(rp)
	t.Cleanup(s.Close)
	t.Cleanup(l.Close)
	return s.URL, &hits
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func set(t *testing.T, l *Lab, f ...Fault) {
	t.Helper()
	if err := l.Set(f); err != nil {
		t.Fatal(err)
	}
}

func get(u string) (*http.Response, string, error) {
	c := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 20 * time.Second}
	r, err := c.Get(u)
	if err != nil {
		return nil, "", err
	}
	defer r.Body.Close()
	b, err := io.ReadAll(r.Body)
	return r, string(b), err
}

func hello(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "hello") }

func TestLatency(t *testing.T) {
	l := &Lab{}
	u, _ := front(t, l, hello)
	set(t, l, fault(t, "f", `{"kind":"latency","settings":{"delay_ms":400}}`))
	start := time.Now()
	r, body, err := get(u)
	if err != nil || r.StatusCode != 200 || body != "hello" {
		t.Fatal(r, body, err)
	}
	if d := time.Since(start); d < 400*time.Millisecond || d > 2*time.Second {
		t.Errorf("took %v", d)
	}
}

func TestTimeoutLosesTheAnswer(t *testing.T) {
	l := &Lab{}
	u, hits := front(t, l, hello)
	set(t, l, fault(t, "f", `{"kind":"timeout","settings":{"after_ms":400}}`))
	start := time.Now()
	if r, _, err := get(u); err == nil {
		t.Fatalf("got an answer: %v", r)
	}
	if d := time.Since(start); d < 400*time.Millisecond || d > 2*time.Second {
		t.Errorf("took %v", d)
	}
	if hits.Load() != 1 {
		t.Errorf("the application got %d requests", hits.Load())
	}
}

func TestResetNeverReachesTheApplication(t *testing.T) {
	l := &Lab{}
	u, hits := front(t, l, hello)
	set(t, l, fault(t, "f", `{"kind":"reset","settings":{"after_ms":0}}`))
	for range 20 {
		if r, _, err := get(u); err == nil {
			t.Fatalf("got an answer: %v", r)
		}
	}
	if hits.Load() != 0 {
		t.Errorf("the application got %d requests", hits.Load())
	}
	if n := l.Hits()["f"]; n != 20 {
		t.Errorf("%d hits", n)
	}
}

func TestCutEndsTheBodyEarly(t *testing.T) {
	l := &Lab{}
	u, _ := front(t, l, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(make([]byte, 200_000)) })
	set(t, l, fault(t, "f", `{"kind":"cut","settings":{"after_bytes":50000}}`))
	r, body, err := get(u)
	if r == nil && err != nil {
		t.Fatalf("the response should have started: %v", err)
	}
	if err == nil || len(body) == 0 || len(body) >= 50_000 {
		t.Errorf("%d bytes, %v", len(body), err)
	}
	set(t, l, fault(t, "g", `{"kind":"cut","settings":{"after_bytes":0}}`))
	if _, _, err := get(u); err == nil {
		t.Error("got an answer")
	}
}

func TestBandwidth(t *testing.T) {
	l := &Lab{}
	u, _ := front(t, l, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(make([]byte, 100_000)) })
	set(t, l, fault(t, "f", `{"kind":"bandwidth","settings":{"kb_per_second":200}}`))
	start := time.Now()
	_, body, err := get(u)
	if d := time.Since(start); err != nil || len(body) != 100_000 || d < 350*time.Millisecond || d > 3*time.Second {
		t.Errorf("%d bytes in %v, %v", len(body), d, err)
	}
}

func TestHTTPError(t *testing.T) {
	l := &Lab{}
	u, hits := front(t, l, hello)
	set(t, l, fault(t, "f", `{"kind":"http_error","settings":{"status":429,"retry_after":7}}`))
	r, body, err := get(u)
	if err != nil || r.StatusCode != 429 || r.Header.Get("Retry-After") != "7" || r.Header.Get(Header) != "http_error" {
		t.Fatal(r, err)
	}
	if !json.Valid([]byte(body)) {
		t.Errorf("body: %s", body)
	}
	if hits.Load() != 0 {
		t.Error("the application was asked")
	}
	if err := l.Set([]Fault{fault(t, "g", `{"kind":"http_error","settings":{"status":200}}`)}); err == nil {
		t.Error("200 is not an error")
	}
}

func TestTheRequestArrivesUnchanged(t *testing.T) {
	l := &Lab{}
	var got *http.Request
	var body []byte
	u, _ := front(t, l, func(w http.ResponseWriter, r *http.Request) {
		got = r
		body, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
	})
	set(t, l, fault(t, "f", `{"kind":"latency","settings":{"delay_ms":1}}`))
	r, err := http.Post(u+"/a%2Fb?x=1;y&z", "text/plain", strings.NewReader("data"))
	if err != nil || r.StatusCode != 201 {
		t.Fatal(r, err)
	}
	r.Body.Close()
	if got.RequestURI != "/a%2Fb?x=1;y&z" || string(body) != "data" || got.ContentLength != 4 {
		t.Errorf("%s %q %d", got.RequestURI, body, got.ContentLength)
	}
	if got.Header.Get("X-Forwarded-For") != "192.0.2.1" || got.Header.Get(detourHeader) != "" || got.Header.Get("Connection") == "close" {
		t.Errorf("headers: %v", got.Header)
	}
}

func TestAFailureOfTheTunnelIsNotInjected(t *testing.T) {
	l := &Lab{}
	t.Cleanup(l.Close)
	set(t, l, fault(t, "f", `{"kind":"latency","settings":{"delay_ms":1}}`))
	mine := errors.New("agent left")
	a := l.Pick("w", "web", "/", always)
	_, err := l.RoundTrip(a, httptest.NewRequest("GET", "http://web/", nil), roundTrip(func(*http.Request) (*http.Response, error) { return nil, mine }))
	if !errors.Is(err, mine) || errors.Is(err, ErrInjected) {
		t.Errorf("%v", err)
	}
}

func TestWebSocket(t *testing.T) {
	l := &Lab{}
	u, _ := front(t, l, func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		_, b, _ := c.Read(r.Context())
		_ = c.Write(r.Context(), websocket.MessageText, b)
		_, _, _ = c.Read(r.Context())
	})
	set(t, l, fault(t, "f", `{"kind":"latency","settings":{"delay_ms":100}}`))
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, u, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	start := time.Now()
	_ = c.Write(ctx, websocket.MessageText, []byte("hi"))
	if _, b, err := c.Read(ctx); err != nil || string(b) != "hi" || time.Since(start) < 100*time.Millisecond {
		t.Errorf("%q %v after %v", b, err, time.Since(start))
	}
}

func TestEndingAFault(t *testing.T) {
	l := &Lab{}
	u, _ := front(t, l, hello)
	set(t, l, fault(t, "slow", `{"kind":"latency","settings":{"delay_ms":10000}}`))
	done := make(chan error, 1)
	go func() { _, _, err := get(u); done <- err }()
	for l.Hits()["slow"] == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(200 * time.Millisecond)
	set(t, l)
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("a request on its way must finish: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the request is still held up")
	}
	f := fault(t, "short", `{"kind":"http_error","settings":{"status":500}}`)
	f.TTLSeconds = 0.2
	set(t, l, f)
	time.Sleep(250 * time.Millisecond)
	if r, _, err := get(u); err != nil || r.StatusCode != 200 {
		t.Errorf("the fault outlived its time: %v %v", r, err)
	}
	l.Expire()
	if len(l.Hits()) != 0 {
		t.Error("an expired fault is still there")
	}
}

func TestWhichFaultApplies(t *testing.T) {
	l := &Lab{}
	t.Cleanup(l.Close)
	h := `"kind":"http_error","settings":{"status":500}}`
	all, api := fault(t, "all", `{"path_prefix":"/",`+h), fault(t, "api", `{"path_prefix":"/api","percent":30,`+h)
	set(t, l, all, api)
	at := func(w, host, path string, roll int) string {
		if a := l.Pick(w, host, path, func(int) int { return roll }); a != nil {
			return a.ID
		}
		return ""
	}
	for _, c := range []struct {
		w, host, path string
		roll          int
		want          string
	}{
		{"w", "web", "/", 99, "all"}, {"w", "web", "/apis", 0, "all"}, {"w", "web", "/api", 29, "api"},
		{"w", "web", "/api/x", 30, ""}, {"other", "web", "/", 0, ""}, {"w", "other", "/", 0, ""},
	} {
		if got := at(c.w, c.host, c.path, c.roll); got != c.want {
			t.Errorf("%+v: got %q", c, got)
		}
	}
	var none *Lab
	if none.Pick("w", "web", "/", always) != nil {
		t.Error("a nil lab has no faults")
	}
}

func TestInnerServerRefusesStrangers(t *testing.T) {
	l := &Lab{}
	t.Cleanup(l.Close)
	set(t, l, fault(t, "f", `{"kind":"latency","settings":{"delay_ms":1}}`))
	if r, _, err := get("http://" + l.inner.addr); err != nil || r.StatusCode != http.StatusForbidden {
		t.Errorf("%v %v", r, err)
	}
}
