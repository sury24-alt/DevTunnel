// Package auth exchanges the user's API key for short-lived credentials.
package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/sury24-alt/devtunnel/agent/transport"
)

type Client struct {
	HTTP   *http.Client
	Server string
	APIKey string
}

type Identity struct {
	User  string `json:"user"`
	KeyID string `json:"key_id"`
}

type TunnelToken struct {
	Token string `json:"token"`
	Name  string `json:"name"`
}

type AccessLink struct {
	URL       string    `json:"url"`
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (c *Client) WhoAmI(ctx context.Context) (*Identity, error) {
	out := &Identity{}
	return out, c.call(ctx, http.MethodGet, "/agent/v1/whoami", nil, out)
}

// TunnelToken gets a token to connect one tunnel. An empty name asks the
// gateway to generate one.
func (c *Client) TunnelToken(ctx context.Context, name string, public bool) (*TunnelToken, error) {
	out := &TunnelToken{}
	return out, c.call(ctx, http.MethodPost, "/agent/v1/tunnel-tokens", map[string]any{"name": name, "public": public}, out)
}

// AccessLink creates an expiring link to a connected private tunnel.
func (c *Client) AccessLink(ctx context.Context, name string, ttl time.Duration) (*AccessLink, error) {
	out := &AccessLink{}
	return out, c.call(ctx, http.MethodPost, "/agent/v1/access-links", map[string]any{"name": name, "ttl_seconds": int64(ttl / time.Second)}, out)
}

func (c *Client) call(ctx context.Context, method, path string, in, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Server+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.APIKey)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	rd := io.LimitReader(resp.Body, 64<<10)
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(rd).Decode(&e)
		if e.Error == "" {
			e.Error = http.StatusText(resp.StatusCode)
		}
		return &transport.StatusError{Code: resp.StatusCode, Message: e.Error}
	}
	return json.NewDecoder(rd).Decode(out)
}
