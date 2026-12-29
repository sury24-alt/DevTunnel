// Package e2e drives the real binaries the way a user would.
package e2e

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

var bin string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "devtunnel-e2e")
	if err != nil {
		panic(err)
	}
	bin = dir
	for name, pkg := range map[string]string{"devtunnel": "agent", "devtunnel-gateway": "gateway"} {
		c := exec.Command("go", "build", "-o", binary(dir, name), "github.com/sury24-alt/devtunnel/"+pkg)
		if out, err := c.CombinedOutput(); err != nil {
			panic(string(out))
		}
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

// binary is where a built program lives. Windows only runs files that end in .exe.
func binary(dir, name string) string {
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(dir, name)
}

func command(env []string, name string, args ...string) *exec.Cmd {
	c := exec.Command(binary(bin, name), args...)
	c.Env = append(os.Environ(), env...)
	return c
}

func TestLoginExposeShareRevoke(t *testing.T) {
	dir := t.TempDir()
	data := filepath.Join(dir, "gw")
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	_, port, _ := net.SplitHostPort(addr)
	base := "https://devtunnel.localhost:" + port

	gw := command(nil, "devtunnel-gateway", "serve", "--data-dir", data, "--listen", addr, "--public-url", base, "--dev-tls", "--region", "Local")
	if err := gw.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { gw.Process.Kill(); gw.Wait() })
	for i := 0; ; i++ {
		if c, err := net.Dial("tcp", addr); err == nil {
			c.Close()
			break
		}
		if i == 100 {
			t.Fatal("gateway did not start")
		}
		time.Sleep(50 * time.Millisecond)
	}
	out, err := command(nil, "devtunnel-gateway", "keys", "create", "--user", "surya", "--data-dir", data).Output()
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(2500 * time.Millisecond) // the running gateway rereads keys every 2 s
	key := strings.TrimSpace(string(out))
	ca := filepath.Join(data, "dev-ca.pem")
	env := []string{"DEVTUNNEL_CONFIG=" + filepath.Join(dir, "config.json")}

	login := func(key string) (string, error) {
		c := command(env, "devtunnel", "login", "--server", base, "--ca-file", ca)
		c.Stdin = strings.NewReader(key + "\n")
		b, err := c.CombinedOutput()
		return string(b), err
	}
	if out, err := login("dtk_wrong_key"); err == nil {
		t.Errorf("wrong key accepted: %s", out)
	}
	if out, err := login(key); err != nil || !strings.Contains(out, "as surya") {
		t.Fatalf("login: %v %s", err, out)
	}

	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "hi from ", r.URL.Path) }))
	defer app.Close()
	_, appPort, _ := net.SplitHostPort(app.Listener.Addr().String())
	agent := command(env, "devtunnel", "expose", "--port", appPort, "--name", "demo")
	stdout, _ := agent.StdoutPipe()
	var stderr strings.Builder
	agent.Stderr = &stderr
	if err := agent.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { agent.Process.Kill() })
	lines := make(chan string, 100)
	go func() {
		for sc := bufio.NewScanner(stdout); sc.Scan(); {
			lines <- sc.Text()
		}
		close(lines)
	}()
	var shown strings.Builder
	await := func(what string) {
		t.Helper()
		limit := time.After(10 * time.Second)
		for {
			select {
			case l, ok := <-lines:
				if !ok {
					t.Fatalf("CLI ended while waiting for %q:\n%s%s", what, shown.String(), stderr.String())
				}
				shown.WriteString(l + "\n")
				if strings.Contains(l, what) {
					return
				}
			case <-limit:
				t.Fatalf("no %q in:\n%s", what, shown.String())
			}
		}
	}
	await("Waiting for incoming")
	link := regexp.MustCompile(`https://demo\.devtunnel\.localhost:\S+__devtunnel_access=\S+`).FindString(shown.String())
	if link == "" || !strings.Contains(shown.String(), "Region:  Local") {
		t.Fatalf("output:\n%s", shown.String())
	}

	pem, _ := os.ReadFile(ca)
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(pem)
	jar, _ := cookiejar.New(nil)
	browser := &http.Client{Jar: jar, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool},
		DialContext: func(ctx context.Context, n, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, n, addr)
		}}}
	fetch := func(u string) (int, string) {
		t.Helper()
		r, err := browser.Get(u)
		if err != nil {
			t.Fatal(err)
		}
		defer r.Body.Close()
		b, _ := io.ReadAll(r.Body)
		return r.StatusCode, string(b)
	}
	page := "https://demo.devtunnel.localhost:" + port + "/page"
	if code, _ := fetch(page); code != 401 {
		t.Errorf("without a link: %d", code)
	}
	if code, b := fetch(link); code != 200 || b != "hi from /" {
		t.Errorf("link: %d %q", code, b)
	}
	if code, b := fetch(page); code != 200 || b != "hi from /page" {
		t.Errorf("after the link: %d %q", code, b)
	}
	await("GET     /page")

	if b, err := command(env, "devtunnel", "share", "demo", "--ttl", "10m").Output(); err != nil || !strings.Contains(string(b), "__devtunnel_access=") {
		t.Errorf("share: %v %s", err, b)
	}
	// Ctrl+C is a normal way to stop.
	windows := runtime.GOOS == "windows" // cannot send it to another process
	stop := func() error { return agent.Process.Signal(syscall.SIGINT) }
	if windows {
		stop = agent.Process.Kill
	}
	if err := stop(); err != nil {
		t.Fatal(err)
	}
	for range lines {
	}
	if err := agent.Wait(); err != nil && !windows {
		t.Errorf("exit after Ctrl+C: %v %s", err, stderr.String())
	}
	id := strings.Split(key, "_")[1]
	if b, err := command(nil, "devtunnel-gateway", "keys", "revoke", id, "--data-dir", data).CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
	time.Sleep(2500 * time.Millisecond)
	if out, err := login(key); err == nil {
		t.Errorf("revoked key accepted: %s", out)
	}
}

func TestGatewayRefusesPublicPlainHTTP(t *testing.T) {
	b, err := command(nil, "devtunnel-gateway", "serve", "--data-dir", t.TempDir(), "--listen", "0.0.0.0:0").CombinedOutput()
	if err == nil || !strings.Contains(string(b), "refusing to serve plain HTTP") {
		t.Errorf("%v: %s", err, b)
	}
}
