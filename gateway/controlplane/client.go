// Package controlplane connects the gateway to the FastAPI backend, which
// owns users, workspaces, API keys, names and routes.
package controlplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/sury24-alt/devtunnel/gateway/connections"
	"github.com/sury24-alt/devtunnel/gateway/lab"
	"github.com/sury24-alt/devtunnel/gateway/routing"
)

type Client struct {
	base      *url.URL
	token     string
	gatewayID string
	http      *http.Client
}

func New(base, token, gatewayID string) (*Client, error) {
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || strings.Trim(u.Path, "/") != "" {
		return nil, fmt.Errorf("control plane URL %q must look like http://127.0.0.1:8000", base)
	}
	if len(token) < 32 {
		return nil, errors.New("DEVTUNNEL_GATEWAY_TOKEN must have at least 32 characters")
	}
	u.Path = ""
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil // the backend is on this machine or a private network
	tr.ResponseHeaderTimeout = 10 * time.Second
	return &Client{base: u, token: token, gatewayID: gatewayID, http: &http.Client{Transport: tr, Timeout: 15 * time.Second}}, nil
}

// Forward passes the CLI's requests on to the backend. The CLI's API key
// travels with them, and the backend checks it.
func (c *Client) Forward(clientIP func(*http.Request) string) http.Handler {
	return &httputil.ReverseProxy{
		Transport: c.http.Transport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(c.base)
			// The API is JSON only, and older CLIs do not say so.
			pr.Out.Header = http.Header{"X-Forwarded-For": {clientIP(pr.In)}, "Content-Type": {"application/json"}}
			for _, k := range []string{"Authorization", "User-Agent"} {
				if v := pr.In.Header.Get(k); v != "" {
					pr.Out.Header.Set(k, v)
				}
			}
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, `{"error":"the control plane is unreachable; try again shortly"}`)
		},
	}
}

type liveTunnel struct {
	ConnectionID string    `json:"connection_id"`
	TunnelID     string    `json:"tunnel_id"`
	WorkspaceID  string    `json:"workspace_id"`
	KeyID        string    `json:"key_id"`
	Public       bool      `json:"public"`
	LocalPort    int       `json:"local_port"`
	AgentVersion string    `json:"agent_version"`
	ConnectedAt  time.Time `json:"connected_at"`
}

type syncRequest struct {
	GatewayID     string                `json:"gateway_id"`
	Tunnels       []liveTunnel          `json:"tunnels"`
	Traffic       []*connections.Counts `json:"traffic"`
	RoutesVersion string                `json:"routes_version"`
	FaultHits     map[string]int64      `json:"fault_hits"` // since each fault started here
}

type syncResponse struct {
	Close         []string             `json:"close"`
	RoutesVersion string               `json:"routes_version"`
	Workspaces    *[]routing.Workspace `json:"workspaces"`
	Inspect       []string             `json:"inspect"` // workspaces with request inspection
	Faults        []lab.Fault          `json:"faults"`
}

func (c *Client) sync(ctx context.Context, in *syncRequest) (*syncResponse, error) {
	in.GatewayID = c.gatewayID
	out := &syncResponse{}
	return out, c.post(ctx, "/internal/v1/sync", in, out)
}

// report sends inspected requests, which are redacted already.
func (c *Client) report(ctx context.Context, entries []json.RawMessage) error {
	return c.post(ctx, "/internal/v1/requests", map[string]any{"requests": entries}, nil)
}

func (c *Client) post(ctx context.Context, path string, in, out any) error {
	b, err := json.Marshal(in)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base.String()+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("control plane: HTTP %d: %s", resp.StatusCode, msg)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}
