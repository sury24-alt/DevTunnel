package protocol

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/coder/websocket"
)

// WebSocket close codes the gateway uses to explain why a tunnel ended.
const (
	CloseBadHandshake websocket.StatusCode = 4400
	CloseRevoked      websocket.StatusCode = 4401 // API key revoked: do not retry
	CloseForbidden    websocket.StatusCode = 4403
	CloseConflict     websocket.StatusCode = 4409 // name in use by another agent
	CloseQuota        websocket.StatusCode = 4429
)

// Hello is the agent's first message.
type Hello struct {
	// InstanceID identifies one running CLI process, so that its reconnect
	// can replace its own stale connection but never somebody else's.
	InstanceID string `json:"instance_id"`
	Public     bool   `json:"public"`
	Version    string `json:"version"`
	// LocalPort is shown to the team. It is information only.
	LocalPort int `json:"local_port,omitempty"`
}

// Welcome is the gateway's reply once the tunnel is registered.
type Welcome struct {
	PublicURL string `json:"public_url"`
	Region    string `json:"region,omitempty"`
}

const handshakeTimeout = 10 * time.Second

// SendControl writes a handshake message.
func SendControl(ctx context.Context, ws *websocket.Conn, t FrameType, v any) error {
	body, err := json.Marshal(v)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	msg := make([]byte, headerSize, headerSize+len(body))
	putHeader(msg, t, 0)
	return ws.Write(ctx, websocket.MessageBinary, append(msg, body...))
}

// ReadControl reads the handshake message of type want.
func ReadControl(ctx context.Context, ws *websocket.Conn, want FrameType, v any) error {
	ctx, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	_, msg, err := ws.Read(ctx)
	if err != nil {
		return err
	}
	t, _, body, err := parseFrame(msg)
	if err != nil {
		return err
	}
	if t != want {
		return fmt.Errorf("%w: got frame type %d during handshake", errMalformed, t)
	}
	return json.Unmarshal(body, v)
}
