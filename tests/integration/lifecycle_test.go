package integration

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/sury24-alt/devtunnel/gateway/server"
	"github.com/sury24-alt/devtunnel/tests/harness"
)

var hello = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "hello") })

func waitOK(t *testing.T, c *http.Client, url string, limit time.Duration) time.Duration {
	t.Helper()
	start := time.Now()
	for time.Since(start) < limit {
		if r, err := c.Get(url); err == nil {
			r.Body.Close()
			if r.StatusCode == 200 {
				return time.Since(start)
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("not reachable within %s", limit)
	return 0
}

func TestReconnectAfterOutage(t *testing.T) {
	g := harness.Start(t, nil)
	key, _ := g.NewKey("alice")
	link := g.Link()
	a := g.Agent(harness.AgentOptions{Key: key, Port: harness.App(t, hello), Public: true, Via: link.Addr})
	c := g.HTTP("")
	if r := do(t, c, "GET", a.URL, nil, nil); r.StatusCode != 200 {
		t.Fatalf("not routable at once: %d", r.StatusCode)
	}
	link.Cut()
	<-a.Disconnected
	if r := do(t, c, "GET", a.URL, nil, nil); r.StatusCode != 404 && r.StatusCode != 502 {
		t.Errorf("during outage: %d", r.StatusCode)
	}
	time.Sleep(6 * time.Second) // long enough for back-off to reach its maximum
	link.Restore()
	t.Logf("reachable again after %s", waitOK(t, c, a.URL, 5*time.Second))
}

// The connection goes silent without being closed, and the gateway still
// believes in it when the agent returns.
func TestReconnectAfterSilentNetworkLoss(t *testing.T) {
	g := harness.Start(t, func(c *server.Config) { c.PingInterval = time.Minute })
	key, _ := g.NewKey("alice")
	link := g.Link()
	a := g.Agent(harness.AgentOptions{Key: key, Port: harness.App(t, hello), Public: true, Via: link.Addr, Name: "demo", Ping: 200 * time.Millisecond})
	link.Freeze()
	select {
	case err := <-a.Disconnected:
		if !strings.Contains(err.Error(), "heartbeat") {
			t.Errorf("reason: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("loss not noticed")
	}
	// Bring the network back; the old connection stays half-dead.
	link.Thaw()
	waitOK(t, g.HTTP(""), a.URL, 5*time.Second)
}

func TestSameNameElsewhere(t *testing.T) {
	g := harness.Start(t, nil)
	alice, _ := g.NewKey("alice")
	bob, _ := g.NewKey("bob")
	port := harness.App(t, hello)
	a := g.Agent(harness.AgentOptions{Key: alice, Port: port, Name: "demo", Public: true})
	if _, err := g.TryAgent(harness.AgentOptions{Key: alice, Port: port, Name: "demo", Public: true}); err == nil || !strings.Contains(err.Error(), "in use") {
		t.Errorf("second agent of the same user: %v", err)
	}
	a.Stop()
	if _, err := g.TryAgent(harness.AgentOptions{Key: bob, Port: port, Name: "demo", Public: true}); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Errorf("another user took the name over: %v", err)
	}
	if b := g.Agent(harness.AgentOptions{Key: alice, Port: port, Name: "demo", Public: true}); b.URL != a.URL {
		t.Errorf("address changed: %s", b.URL)
	}
}

func TestTunnelDisappearsWithAgent(t *testing.T) {
	g := harness.Start(t, nil)
	a := g.Expose(hello)
	c := g.HTTP("")
	if r := do(t, c, "GET", a.URL, nil, nil); r.StatusCode != 200 {
		t.Fatalf("not routable at once: %d", r.StatusCode)
	}
	a.Stop()
	time.Sleep(200 * time.Millisecond)
	if r := do(t, c, "GET", a.URL, nil, nil); r.StatusCode != 404 {
		t.Errorf("got %d", r.StatusCode)
	}
}

func TestTunnelQuota(t *testing.T) {
	g := harness.Start(t, func(c *server.Config) { c.MaxTunnelsPerUser = 2 })
	alice, _ := g.NewKey("alice")
	bob, _ := g.NewKey("bob")
	port := harness.App(t, hello)
	g.Agent(harness.AgentOptions{Key: alice, Port: port})
	g.Agent(harness.AgentOptions{Key: alice, Port: port})
	if _, err := g.TryAgent(harness.AgentOptions{Key: alice, Port: port}); err == nil || !strings.Contains(err.Error(), "quota") {
		t.Errorf("third tunnel: %v", err)
	}
	g.Agent(harness.AgentOptions{Key: bob, Port: port}) // unaffected
}
