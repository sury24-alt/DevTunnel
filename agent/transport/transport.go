// Package transport opens connections from the agent to the gateway.
package transport

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/sury24-alt/devtunnel/gateway/protocol"
)

// NewHTTPClient returns a client for the gateway. caFile optionally adds a
// CA, for gateways running with --dev-tls. It speaks HTTP/1.1 only, because
// WebSocket upgrades need that, and it honours HTTPS_PROXY.
func NewHTTPClient(caFile string) (*http.Client, error) {
	tc := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, fmt.Errorf("CA file: %w", err)
		}
		if tc.RootCAs, err = x509.SystemCertPool(); err != nil {
			tc.RootCAs = x509.NewCertPool()
		}
		if !tc.RootCAs.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("CA file %s has no certificates", caFile)
		}
	}
	return &http.Client{Transport: &http.Transport{
		Proxy: func(r *http.Request) (*url.URL, error) {
			if isLocal(r.URL.Hostname()) {
				return nil, nil
			}
			return http.ProxyFromEnvironment(r)
		},
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if host, port, err := net.SplitHostPort(addr); err == nil && isLocal(host) {
				addr = net.JoinHostPort("localhost", port)
			}
			return dialer.DialContext(ctx, network, addr)
		},
		TLSClientConfig:     tc,
		TLSHandshakeTimeout: 10 * time.Second, IdleConnTimeout: 30 * time.Second,
	}}, nil
}

var dialer = &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}

// isLocal matches names that RFC 6761 reserves for this machine. Browsers
// resolve them without DNS, but not every operating system does.
func isLocal(host string) bool { return strings.HasSuffix(host, ".localhost") }

// StatusError is an HTTP error reply from the gateway.
type StatusError struct {
	Code    int
	Message string
}

func (e *StatusError) Error() string { return fmt.Sprintf("gateway: %s (HTTP %d)", e.Message, e.Code) }

// Dial opens a tunnel connection and completes the handshake.
func Dial(ctx context.Context, hc *http.Client, server, token string, hello protocol.Hello) (*websocket.Conn, *protocol.Welcome, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	ws, resp, err := websocket.Dial(ctx, server+"/agent/v1/connect", &websocket.DialOptions{
		HTTPClient:   hc,
		HTTPHeader:   http.Header{"Authorization": {"Bearer " + token}},
		Subprotocols: []string{protocol.Subprotocol},
	})
	if err != nil {
		if resp != nil && resp.StatusCode >= 400 {
			msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return nil, nil, &StatusError{resp.StatusCode, string(msg)}
		}
		return nil, nil, err
	}
	w := &protocol.Welcome{}
	if err = protocol.SendControl(ctx, ws, protocol.FrameHello, hello); err == nil {
		err = protocol.ReadControl(ctx, ws, protocol.FrameWelcome, w)
	}
	if err != nil {
		ws.CloseNow()
		return nil, nil, err
	}
	return ws, w, nil
}
