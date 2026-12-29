# Architecture (phase 1)

```
visitor ──HTTPS──> gateway ══one WebSocket (TLS)══> agent ──HTTP──> localhost:PORT
                      ^                               │
                      └────── agent dials out ────────┘
```

The agent opens the connection, so the developer's router and firewall need no
changes.

## A request, step by step

1. `gateway/server` separates agent API calls (base domain) from tunnel
   traffic (subdomains).
2. `gateway/proxy` finds the tunnel by name, checks access and the rate limit,
   and strips DevTunnel's own credentials from the request.
3. `gateway/protocol` opens a stream on the agent's connection and sends the
   request head, then the body as it arrives.
4. `agent/tunnel` sends the request to the fixed local port and streams the
   response back on the same stream.

The gateway uses Go's `httputil.ReverseProxy` with a custom transport that
speaks the tunnel protocol. Header rules, upgrades and trailers therefore come
from the standard library.

## Connecting

1. The CLI exchanges its API key for a token that is valid for 2 minutes and
   for one tunnel name.
2. It opens the WebSocket with that token and sends HELLO.
3. The gateway registers the tunnel and answers WELCOME with the public URL.

Both sides ping every 10 seconds, and close the connection if no answer comes
within another 10. The agent then retries with back-off of at most 3 seconds.
Each CLI process has a random instance ID, so its reconnect can replace its own
dead connection, but never another agent's.

## State

| Data | Where | Later |
|---|---|---|
| Live connections | Gateway memory | Stays in memory |
| Rate limits | Gateway memory | Redis, phase 2 |
| API keys, name reservations | JSON files, mode 0600 | PostgreSQL, phase 2 |
| Signing secret | File or `DEVTUNNEL_SIGNING_SECRET` | Shared with the control plane |

In phase 2 the FastAPI control plane can issue the same HS256 connect tokens
(`gateway/security/tokens.go`), so the gateway and CLI need little change.

## Known limits

- One gateway process. Running several needs shared routing state.
- HTTP and WebSocket only; no raw TCP tunnels.
- WebTransport and HTTP/2 to the local application are not supported.
