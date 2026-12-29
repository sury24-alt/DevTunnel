# Architecture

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

## Control plane (phase 2)

```
browser ──> dashboard (Next.js) ──> backend (FastAPI) ──> PostgreSQL, Redis
                                        ^
CLI ──────> gateway ────────────────────┘
```

With `--control-plane-url`, the gateway leaves accounts, keys, names and routes
to the backend:

- The CLI's calls for login, tunnel tokens and access links are passed on to the
  backend. The CLI needs only the gateway's address.
- Every 2 seconds, and soon after a tunnel comes or goes, the gateway sends one
  sync request with its live tunnels and traffic counts. The answer lists
  connections to end and, if they changed, all workspace routes.

If the backend is down, new tunnels are refused, while existing tunnels and
routes keep working. Revocations then wait until it is back.

An API key acts for one person in one workspace, with that person's current
role. The backend signs connect tokens and access links with the secret that it
shares with the gateway.

### One address, several services

A workspace has a subdomain of its own. The gateway compares the request path
with the workspace's routes, in whole segments, and the longest match wins. The
request then goes to that route's tunnel. Because the browser sees a single
address, relative API calls need no CORS and cookies work across services.

A route can remove its prefix before forwarding. The service then receives the
prefix in `X-Forwarded-Prefix`, for building links and redirects.

### Dashboard sessions

The browser holds only HttpOnly cookies. The dashboard's server keeps the tokens
in them, renews them, and adds them to requests to the backend. It refuses
writes whose `Origin` is not its own address.

Accounts come from Supabase Auth. `DEVTUNNEL_AUTH_MODE=local` stores them in
PostgreSQL instead, and is refused outside development.

## State

| Data | Standalone gateway | With the control plane |
|---|---|---|
| Live connections | Gateway memory | Gateway memory |
| Who is connected, for display | – | Redis, expires after 15 seconds |
| API keys, names | JSON files, mode 0600 | PostgreSQL |
| Workspaces, members, invitations, routes, audit log | – | PostgreSQL |
| Traffic per tunnel and minute | – | PostgreSQL, 30 days |
| Rate limits | Gateway memory | Gateway memory for tunnels; Redis for the API |
| Signing secret | File or `DEVTUNNEL_SIGNING_SECRET` | `DEVTUNNEL_SIGNING_SECRET`, on both |

Redis holds nothing that cannot be rebuilt within seconds.

## Known limits

- One gateway process. The backend records which gateway owns a tunnel, but
  gateways do not forward requests to each other yet.
- HTTP and WebSocket only; no raw TCP tunnels.
- WebTransport and HTTP/2 to the local application are not supported.
- Response times are measured until the first byte, and grouped into buckets, so
  the P95 is an estimate.
