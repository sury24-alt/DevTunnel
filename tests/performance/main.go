// Command performance measures a real gateway process and real agent
// processes on one machine and prints a Markdown report. Run it from the
// repository root after building the binaries: make bench
//
// With -server it measures a gateway that is already running, with that
// gateway's own limits; tests/production/smoke.py --bench does so for the
// production containers.
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var (
	tunnels = flag.Int("tunnels", 50, "connected agents")
	conc    = flag.Int("concurrency", 100, "concurrent requests")
	rps     = flag.Int("rate", 500, "requests per second in the latency test")
	dur     = flag.Duration("duration", 10*time.Second, "length of each measurement")
	size    = flag.Int("size", 1024, "response bytes")
	bin     = flag.String("bin", "bin", "directory with the binaries")
	slow    = flag.Duration("app-delay", 200*time.Millisecond, "how long the slow application takes")
	remote  = flag.String("server", "", "measure this gateway instead of starting one; it must be on this machine")
	caFile  = flag.String("ca-file", "", "with -server: its certificate authority")
	apiKeys = flag.String("api-keys", "", "with -server: comma-separated keys, one per 10 tunnels")
)

func must[T any](v T, err error) T {
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
	return v
}

type result struct {
	lat     []time.Duration
	failed  int
	elapsed time.Duration
}

func (r *result) p(q float64) time.Duration {
	if len(r.lat) == 0 {
		return 0
	}
	return r.lat[min(int(q*float64(len(r.lat))), len(r.lat)-1)]
}

func (r *result) row(name string) {
	ok := len(r.lat)
	fmt.Printf("| %s | %d | %.3f%% | %.0f/s | %s | %s | %s |\n", name, ok+r.failed, 100*float64(ok)/float64(ok+r.failed),
		float64(ok)/r.elapsed.Seconds(), ms(r.p(.5)), ms(r.p(.95)), ms(r.p(.99)))
}

func ms(d time.Duration) string { return fmt.Sprintf("%.2f ms", float64(d.Microseconds())/1000) }

type collector struct {
	mu sync.Mutex
	result
}

func (c *collector) get(hc *http.Client, url string, from time.Time) {
	ok := false
	if resp, err := hc.Get(url); err == nil {
		n, err := io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		ok = err == nil && resp.StatusCode == 200 && n == int64(*size)
	}
	d := time.Since(from)
	c.mu.Lock()
	defer c.mu.Unlock()
	if ok {
		c.lat = append(c.lat, d)
	} else {
		c.failed++
	}
}

func (c *collector) done(start time.Time) *result {
	c.elapsed = time.Since(start)
	slices.Sort(c.lat)
	return &c.result
}

// closed keeps n requests in flight all the time: a saturation test.
func closed(hc *http.Client, urls []string, n int) *result {
	c := &collector{}
	start := time.Now()
	var wg sync.WaitGroup
	for w := range n {
		wg.Go(func() {
			for time.Since(start) < *dur {
				c.get(hc, urls[w%len(urls)], time.Now())
			}
		})
	}
	wg.Wait()
	return c.done(start)
}

// paced starts requests on a fixed schedule and measures from the scheduled
// time, so that a stall is not hidden by requests that were never sent.
func paced(hc *http.Client, urls []string, rate int) *result {
	c := &collector{}
	start := time.Now()
	var wg sync.WaitGroup
	total := int(dur.Seconds() * float64(rate))
	for i := range total {
		at := start.Add(time.Duration(i) * time.Second / time.Duration(rate))
		time.Sleep(time.Until(at))
		wg.Go(func() { c.get(hc, urls[i%len(urls)], at) })
	}
	wg.Wait()
	return c.done(start)
}

func main() {
	flag.Parse()
	dir := must(os.MkdirTemp("", "devtunnel-bench"))
	defer os.RemoveAll(dir)
	payload := []byte(strings.Repeat("x", *size))
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			time.Sleep(*slow)
		}
		w.Write(payload)
	}))
	defer app.Close()
	_, appPort, _ := net.SplitHostPort(app.Listener.Addr().String())

	own := *remote == ""
	addr, base, ca := "127.0.0.1:443", *remote, *caFile
	if own {
		ln := must(net.Listen("tcp", "127.0.0.1:0"))
		addr = ln.Addr().String()
		ln.Close()
		_, port, _ := net.SplitHostPort(addr)
		base = "https://devtunnel.localhost:" + port
		ca = filepath.Join(dir, "dev-ca.pem")
	}
	gwBin, cli := filepath.Join(*bin, "devtunnel-gateway"), filepath.Join(*bin, "devtunnel")
	startGateway := func() *exec.Cmd {
		c := exec.Command(gwBin, "serve", "--data-dir", dir, "--listen", addr, "--public-url", base, "--dev-tls",
			"--api-rate", "1000", "--api-burst", "1000", "--tunnel-rate", "1e6", "--tunnel-burst", "1000000")
		c.Stderr = must(os.Create(filepath.Join(dir, "gateway.log")))
		must(0, c.Start())
		return c
	}
	// The default quota is 10 tunnels per user, so use as many users as needed.
	keys := strings.Split(*apiKeys, ",")
	if own {
		keys = nil
	}
	for i := 0; own && i < *tunnels; i += 10 {
		out := must(exec.Command(gwBin, "keys", "create", "--user", fmt.Sprint("bench", i), "--data-dir", dir).Output())
		keys = append(keys, strings.TrimSpace(string(out)))
	}
	var gw *exec.Cmd
	if own {
		gw = startGateway()
		defer func() { gw.Process.Kill(); gw.Wait() }()
	}

	pool := x509.NewCertPool()
	for {
		pem, err := os.ReadFile(ca)
		if c, derr := net.Dial("tcp", addr); err == nil && derr == nil {
			c.Close()
			pool.AppendCertsFromPEM(pem)
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	hc := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{
		MaxIdleConnsPerHost: 1000, TLSClientConfig: &tls.Config{RootCAs: pool},
		DialContext: func(ctx context.Context, n, a string) (net.Conn, error) {
			if strings.Contains(a, "devtunnel.localhost:") {
				a = addr
			}
			return (&net.Dialer{}).DialContext(ctx, n, a)
		}}}

	var urls []string
	for i := range *tunnels {
		name := fmt.Sprintf("bench-%d", i)
		c := exec.Command(cli, "expose", "--port", appPort, "--public", "--quiet", "--name", name)
		c.Env = append(os.Environ(), "DEVTUNNEL_SERVER="+base, "DEVTUNNEL_API_KEY="+keys[i/10], "DEVTUNNEL_CA_FILE="+ca)
		c.Stderr = os.Stderr
		must(0, c.Start())
		defer func() { c.Process.Kill(); c.Wait() }()
		if !own {
			// All agents share one address here, and the gateway limits how
			// often one address may connect.
			time.Sleep(800 * time.Millisecond)
		}
		urls = append(urls, strings.Replace(base, "//", "//"+name+".", 1)+"/")
	}
	reachable := func() int {
		var n atomic.Int32
		var wg sync.WaitGroup
		for _, u := range urls {
			wg.Go(func() {
				if r, err := hc.Get(u); err == nil {
					io.Copy(io.Discard, r.Body)
					r.Body.Close()
					if r.StatusCode == 200 {
						n.Add(1)
					}
				}
			})
		}
		wg.Wait()
		return int(n.Load())
	}
	for start := time.Now(); reachable() < *tunnels && time.Since(start) < 20*time.Second; {
		time.Sleep(200 * time.Millisecond)
	}
	fmt.Printf("Machine: %d CPU cores, %s/%s, %s. Everything ran on this machine over loopback with TLS.\n\n", runtime.NumCPU(), runtime.GOOS, runtime.GOARCH, runtime.Version())
	fmt.Printf("Tunnels reachable at the same time: %d of %d. Response size: %d bytes.\n\n", reachable(), *tunnels, *size)

	direct := []string{app.URL + "/"}
	fmt.Println("| Measurement | Requests | Success | Throughput | P50 | P95 | P99 |\n|---|---|---|---|---|---|---|")
	d := paced(hc, direct, *rps)
	d.row(fmt.Sprintf("Direct to the app, %d requests/s", *rps))
	t := paced(hc, urls, *rps)
	t.row(fmt.Sprintf("Through DevTunnel, %d requests/s", *rps))
	// Each request stays open while the application works.
	slowURLs := make([]string, len(urls))
	for i, u := range urls {
		slowURLs[i] = u + "slow"
	}
	inFlight := int(float64(*conc) / slow.Seconds())
	paced(hc, slowURLs, inFlight).row(fmt.Sprintf("Through DevTunnel, %d in flight, application takes %s", *conc, *slow))
	if !own {
		fmt.Printf("\nAdded P95 latency at %d requests/s: %s\n", *rps, ms(t.p(.95)-d.p(.95)))
		return // the saturation test would only measure the rate limit
	}
	closed(hc, direct, *conc).row(fmt.Sprintf("Direct to the app, %d concurrent, no pause", *conc))
	closed(hc, urls, *conc).row(fmt.Sprintf("Through DevTunnel, %d concurrent, no pause", *conc))
	fmt.Printf("\nAdded P95 latency at %d requests/s: %s\n\n", *rps, ms(t.p(.95)-d.p(.95)))

	// Kill the gateway abruptly, keep it down long enough for back-off to
	// reach its maximum, and time the recovery.
	gw.Process.Signal(syscall.SIGKILL)
	gw.Wait()
	time.Sleep(8 * time.Second)
	gw = startGateway()
	start := time.Now()
	first := time.Duration(0)
	for {
		n := reachable()
		if n > 0 && first == 0 {
			first = time.Since(start)
		}
		if n == *tunnels || time.Since(start) > 60*time.Second {
			fmt.Printf("After a gateway crash and 8 s of downtime: first tunnel back in %.1f s, %d of %d back in %.1f s.\n", first.Seconds(), n, *tunnels, time.Since(start).Seconds())
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}
