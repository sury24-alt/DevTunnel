// Package integration tests the gateway and agent together.
package integration

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/sury24-alt/devtunnel/agent/tunnel"
	"github.com/sury24-alt/devtunnel/gateway/server"
	"github.com/sury24-alt/devtunnel/tests/harness"
)

func do(t *testing.T, c *http.Client, method, url string, body io.Reader, h http.Header) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, url, body)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range h {
		req.Header[k] = v
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func TestRequestReachesApplicationIntact(t *testing.T) {
	g := harness.Start(t, nil)
	var got *http.Request
	var body []byte
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		body, _ = io.ReadAll(r.Body)
		w.Header().Add("Set-Cookie", "a=1")
		w.Header().Add("Set-Cookie", "b=2")
		w.Header()["X-Latin1"] = []string{"caf\xe9"}
		w.WriteHeader(http.StatusTeapot)
		io.WriteString(w, "short and stout")
	}))
	const target = "//x/a%2Fb/%E0%B0%A4?q=1;2&q=%zz&empty"
	conn := g.Dial(a.Host)
	fmt.Fprintf(conn, "PATCH %s HTTP/1.1\r\nHost: %s\r\nX-Multi: 1\r\nX-Multi: 2\r\nAuthorization: Bearer app-token\r\nContent-Length: 5\r\n\r\nhello", target, a.Host)
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	text := harness.Body(t, resp)
	if resp.StatusCode != 418 || text != "short and stout" || resp.ContentLength != 15 {
		t.Errorf("response: %d %q length %d", resp.StatusCode, text, resp.ContentLength)
	}
	if c := resp.Header["Set-Cookie"]; len(c) != 2 {
		t.Errorf("Set-Cookie: %q", c)
	}
	if resp.Header.Get("X-Latin1") != "caf\xe9" {
		t.Errorf("latin-1 header changed: %q", resp.Header.Get("X-Latin1"))
	}
	if got.Method != "PATCH" || got.RequestURI != target || string(body) != "hello" {
		t.Errorf("request: %s %s %q", got.Method, got.RequestURI, body)
	}
	if got.Host != a.Host || len(got.Header["X-Multi"]) != 2 || got.Header.Get("Authorization") != "Bearer app-token" {
		t.Errorf("host %q, headers %v", got.Host, got.Header)
	}
	if got.Header.Get("X-Forwarded-Proto") != "https" || got.Header.Get("X-Forwarded-For") != "127.0.0.1" || got.Header.Get("X-Forwarded-Host") != a.Host {
		t.Errorf("forwarding headers: %v", got.Header)
	}
}

func TestMethodsAndBodylessResponses(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/204":
			w.WriteHeader(204)
		case "/304":
			w.Header().Set("Etag", `"x"`)
			w.WriteHeader(304)
		default:
			w.Header().Set("X-Method", r.Method)
			w.Header().Set("Content-Length", "4")
			if r.Method != "HEAD" {
				io.WriteString(w, "body")
			}
		}
	}))
	c := g.HTTP("")
	for _, m := range []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"} {
		r := do(t, c, m, a.URL+"/", nil, nil)
		if r.Header.Get("X-Method") != m || r.ContentLength != 4 {
			t.Errorf("%s: %v length %d", m, r.Header, r.ContentLength)
		}
	}
	for _, code := range []int{204, 304} {
		if r := do(t, c, "GET", fmt.Sprint(a.URL, "/", code), nil, nil); r.StatusCode != code {
			t.Errorf("got %d, want %d", r.StatusCode, code)
		}
	}
}

func TestLargeBodiesBothWays(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			h := sha256.New()
			n, err := io.Copy(h, r.Body)
			fmt.Fprintf(w, "%d %x %v", n, h.Sum(nil), err)
			return
		}
		w.Write(bytes.Repeat([]byte("0123456789abcdef"), 2<<20))
	}))
	data := make([]byte, 20<<20)
	rand.Read(data)
	want := fmt.Sprintf("%d %x <nil>", len(data), sha256.Sum256(data))
	c := g.HTTP("")
	if got := harness.Body(t, do(t, c, "POST", a.URL, bytes.NewReader(data), nil)); got != want {
		t.Errorf("sized upload: %s", got)
	}
	if got := harness.Body(t, do(t, c, "POST", a.URL, struct{ io.Reader }{bytes.NewReader(data)}, nil)); got != want {
		t.Errorf("chunked upload: %s", got)
	}
	if got := harness.Body(t, do(t, c, "GET", a.URL, nil, nil)); len(got) != 32<<20 {
		t.Errorf("download: %d bytes", len(got))
	}
}

func TestApplicationAnswersBeforeReadingUpload(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Connection", "close")
		http.Error(w, "too big", http.StatusRequestEntityTooLarge)
	}))
	conn := g.Dial(a.Host)
	fmt.Fprintf(conn, "POST / HTTP/1.1\r\nHost: %s\r\nContent-Length: 104857600\r\n\r\npartial", a.Host)
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil || resp.StatusCode != 413 {
		t.Fatalf("%v %v", resp, err)
	}
}

func TestServerSentEventsArriveImmediately(t *testing.T) {
	g := harness.Start(t, nil)
	next := make(chan struct{})
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for i := range 3 {
			fmt.Fprintf(w, "data: %d\n\n", i)
			w.(http.Flusher).Flush()
			<-next // the test releases this only after seeing the event
		}
	}))
	r := do(t, g.HTTP(""), "GET", a.URL, nil, nil)
	sc := bufio.NewScanner(r.Body)
	for i := range 3 {
		if !sc.Scan() || sc.Text() != "data: "+strconv.Itoa(i) {
			t.Fatalf("event %d: %q", i, sc.Text())
		}
		sc.Scan()
		next <- struct{}{}
	}
}

func TestWebSocketPassthrough(t *testing.T) {
	g := harness.Start(t, nil)
	closed := make(chan websocket.StatusCode, 1)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Accept also checks Origin against Host, as real apps do.
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"hmr"}})
		if err != nil {
			return
		}
		ws.SetReadLimit(4 << 20)
		for {
			typ, b, err := ws.Read(context.Background())
			if err != nil {
				closed <- websocket.CloseStatus(err)
				return
			}
			_ = ws.Write(context.Background(), typ, b)
		}
	}))
	ws, _, err := websocket.Dial(t.Context(), a.URL, &websocket.DialOptions{
		HTTPClient: g.HTTP(""), Subprotocols: []string{"hmr"}, HTTPHeader: http.Header{"Origin": {a.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if ws.Subprotocol() != "hmr" {
		t.Error("subprotocol lost")
	}
	ws.SetReadLimit(4 << 20)
	for _, n := range []int{0, 5, 3 << 20} {
		msg := bytes.Repeat([]byte("x"), n)
		if err := ws.Write(t.Context(), websocket.MessageBinary, msg); err != nil {
			t.Fatal(err)
		}
		if _, got, err := ws.Read(t.Context()); err != nil || !bytes.Equal(got, msg) {
			t.Fatalf("echo of %d bytes: %d, %v", n, len(got), err)
		}
	}
	if err := ws.Close(websocket.StatusNormalClosure, "bye"); err != nil {
		t.Errorf("close handshake: %v", err)
	}
	select {
	case code := <-closed:
		if code != websocket.StatusNormalClosure {
			t.Errorf("application saw close code %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Error("application did not see the close")
	}
}

func TestTrailers(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Trailer", "X-Sum")
		io.WriteString(w, "data")
		w.Header().Set("X-Sum", "42")
	}))
	r := do(t, g.HTTP(""), "GET", a.URL, nil, nil)
	harness.Body(t, r)
	if r.Trailer.Get("X-Sum") != "42" {
		t.Errorf("trailers: %v", r.Trailer)
	}
}

func TestConcurrentRequestsAreNotMixedUp(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		time.Sleep(time.Duration(len(b)%7) * time.Millisecond)
		fmt.Fprintf(w, "%s|%s", r.URL.Query().Get("id"), b)
	}))
	c := g.HTTP("")
	// One connection for each worker. Without a limit Go opens spare ones, and
	// Windows refuses connections when too many arrive at once.
	c.Transport.(*http.Transport).MaxConnsPerHost = 100
	var wg sync.WaitGroup
	for w := range 100 {
		wg.Go(func() {
			for i := range 20 {
				id := fmt.Sprintf("%d-%d", w, i)
				body := strings.Repeat(id, 1+(w*i)%3000)
				resp, err := c.Post(a.URL+"/?id="+id, "text/plain", strings.NewReader(body))
				if err != nil {
					t.Error(err)
					return
				}
				got, _ := io.ReadAll(resp.Body)
				resp.Body.Close()
				if string(got) != id+"|"+body {
					t.Errorf("request %s got somebody else's response", id)
				}
			}
		})
	}
	wg.Wait()
}

func TestVisitorDisconnectCancelsLocalRequest(t *testing.T) {
	g := harness.Start(t, nil)
	started, cancelled := make(chan struct{}), make(chan struct{})
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(cancelled)
	}))
	ctx, cancel := context.WithCancel(t.Context())
	req, _ := http.NewRequestWithContext(ctx, "GET", a.URL, nil)
	go g.HTTP("").Do(req)
	<-started
	cancel()
	select {
	case <-cancelled:
	case <-time.After(5 * time.Second):
		t.Fatal("local request kept running")
	}
}

func TestInterruptedResponseIsNotPresentedAsComplete(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "first half")
		w.(http.Flusher).Flush()
		panic(http.ErrAbortHandler)
	}))
	r := do(t, g.HTTP(""), "GET", a.URL, nil, nil)
	if b, err := io.ReadAll(r.Body); err == nil {
		t.Fatalf("truncated response looked complete: %q", b)
	}
}

func TestErrorResponses(t *testing.T) {
	g := harness.Start(t, func(c *server.Config) { c.ResponseTimeout = 200 * time.Millisecond; c.MaxStreams = 3 })
	key, _ := g.NewKey("alice")
	c := g.HTTP("")

	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	dead := harness.PortOf(ln.Addr())
	ln.Close()
	down := g.Agent(harness.AgentOptions{Key: key, Port: dead, Public: true})
	if r := do(t, c, "GET", down.URL, nil, nil); r.StatusCode != 502 || !strings.Contains(harness.Body(t, r), "Is it running?") {
		t.Errorf("application down: %d", r.StatusCode)
	}

	hang := g.Expose(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	if r := do(t, c, "GET", hang.URL, nil, nil); r.StatusCode != 504 {
		t.Errorf("hanging application: %d", r.StatusCode)
	}

	var busy atomic.Int32
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			if r, err := c.Get(hang.URL); err == nil {
				r.Body.Close()
				if r.StatusCode == 503 {
					busy.Add(1)
				}
			}
		})
	}
	wg.Wait()
	if busy.Load() != 7 {
		t.Errorf("%d of 10 requests refused with a limit of 3", busy.Load())
	}

	if r := do(t, c, "GET", strings.Replace(hang.URL, hang.Name, "nobody", 1), nil, nil); r.StatusCode != 404 {
		t.Errorf("unknown tunnel: %d", r.StatusCode)
	}
}

func TestHostHeaderRewrite(t *testing.T) {
	g := harness.Start(t, nil)
	key, _ := g.NewKey("alice")
	port := harness.App(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, r.Host) }))
	a := g.Agent(harness.AgentOptions{Key: key, Port: port, Public: true, Mod: func(o *tunnel.Options) { o.RewriteHost = true }})
	if got := harness.Body(t, do(t, g.HTTP(""), "GET", a.URL, nil, nil)); got != fmt.Sprint("localhost:", port) {
		t.Errorf("Host %q", got)
	}
}
