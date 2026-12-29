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

## From a bug to a test (phase 3)

```
tester's browser ──> gateway ──> backend ──> PostgreSQL, S3 storage
  recorder.js                       │
                                  Redis queue
                                    v
                    worker ──stdin/stdout── container: Playwright, no network
                      └──────> gateway ──> agent ──> application
```

### Recording

1. A recording link carries a signed token for one recording. The gateway keeps
   it in an HttpOnly cookie and adds one script tag to the HTML pages it serves
   to this visitor. The application needs no changes.
2. Nothing is recorded until the visitor presses **Start recording**. The script
   then records the page with rrweb, plus steps (clicks, typing, navigation)
   and errors. Each step has several ways to find its element, the most
   readable first.
3. The visitor can point at an element and say what it should show. That becomes
   the check that fails while the bug is there.
4. The script removes secrets, then uploads in numbered chunks to the
   application's own address. The gateway passes them to the backend.

Typed text is hidden unless the creator of the link chose to record it.
Passwords, card numbers and similar fields are always hidden.

### Request inspection

The gateway copies requests of recordings, and all requests of workspaces that
turned on inspection. It removes secrets by header, field and parameter name,
and sends the rest to the backend. It keeps only JSON and form bodies up to
32 KB, because only those can be checked. If the backend is slow, copies are
dropped; visitors never wait for them.

### Generated tests

A test is a list of steps in the database. Its Python code is always generated
from them, with every value escaped, so nobody can store code of their own.
Changing a step cancels the approval.

The worker runs a test in a Docker container with no network, a read-only disk,
no privileges, and limits on memory, CPU, processes and time. Playwright's
browser uses a SOCKS proxy inside the container, whose data travels over the
container's stdin and stdout. The worker opens the real connections: to the
tested address, and to public addresses on ports 80 and 443 for fonts and
scripts from a CDN.

## Failures and replays (phase 4)

### Network lab

```
visitor ──> gateway ──TCP──> Toxiproxy ──TCP──> gateway ──> agent ──> application
                     only requests that a fault hits
```

The backend sends the faults in force with every sync, so a change takes effect
within about 2 seconds. A fault names an address, a path, a share of the
requests and an end. The most specific path wins, then the newest fault.

Toxiproxy runs as a library inside the gateway, on loopback connections. As a
separate server it would have to connect back into the gateway for every request,
and be deployed and secured. Each request that a fault hits gets a connection of its
own. If the fault ends that connection, the gateway drops the visitor's too,
instead of sending an error page.

| Failure | Toxic | Does the application get the request? |
|---|---|---|
| Slow answers | `latency` | yes |
| Slow connection | `bandwidth` | yes |
| Timeout | `timeout` | yes, but its answer is lost |
| Connection lost | `reset_peer` | no |
| Interrupted answer | `limit_data` | yes |
| HTTP error | none; the gateway answers | no |

Requests that a fault hit are marked in the request list, and left out of the
traffic numbers.

### Replay

1. A developer picks an inspected request, fills in the secrets that were not
   kept, and confirms if the method can change data.
2. The backend stores what to send, encrypted, and queues the replay's ID.
3. The worker takes the text, deletes it from the database, and sends the
   request to the gateway with an access token and a signed mark.
4. The gateway sees the mark, captures and redacts the exchange as usual, and
   reports it as the replay's answer.

So both answers went through the same redaction, and the worker stores nothing
that it receives. The comparison is computed when somebody looks, by fixed
rules: status, headers except those that always vary, and JSON field by field.
People can add fields to ignore, which the next replay of that address takes
over. If a body was not kept, the result is "not fully comparable", never "same".

## Production (phase 5)

```
internet ──443──> nginx ──┬──> gateway ────┐
                          └──> dashboard ──┴──> backend ──> postgres, redis, storage
                                                                  │
                             Docker socket <── worker ────────────┘
prometheus ──> gateway, backend, worker      grafana ──> prometheus
```

Docker networks separate the parts: Nginx cannot reach the backend or the
databases, and the dashboard cannot reach the databases. The databases have no
way out to the internet. Containers of our own run without root, privileges or
a writable disk.

Nginx replaces `X-Forwarded-For` instead of extending it, since it is the first
server that a visitor reaches. When the network lab breaks a connection, Nginx
drops the visitor's too. If the gateway is down, it answers 502.

Each service has a separate port for Prometheus, which is not published. Metrics
have no labels for tunnels, workspaces or people, so they reveal no names and
cannot grow without limit. Traffic per tunnel stays in PostgreSQL, where
permissions apply.

There is no distributed tracing. One request passes only a few parts, and the
gateway's timing covers the longest of them.

## State

| Data | Standalone gateway | With the control plane |
|---|---|---|
| Live connections | Gateway memory | Gateway memory |
| Who is connected, for display | – | Redis, expires after 15 seconds |
| API keys, names | JSON files, mode 0600 | PostgreSQL |
| Workspaces, members, invitations, routes, audit log | – | PostgreSQL |
| Recordings' events, screenshots, traces | – | S3 storage, 30 days |
| Steps, errors, tests, runs | – | PostgreSQL; recordings and runs 30 days |
| Inspected requests | – | PostgreSQL, 24 hours and at most 2,000 per workspace; those of a recording as long as the recording |
| Faults | – | PostgreSQL, 7 days after they end; Gateway memory while in force |
| Replays, with both answers | – | PostgreSQL, 30 days and at most 200 per workspace |
| Traffic per tunnel and minute | – | PostgreSQL, 30 days |
| Rate limits | Gateway memory | Gateway memory for tunnels; Redis for the API |
| Signing secret | File or `DEVTUNNEL_SIGNING_SECRET` | `DEVTUNNEL_SIGNING_SECRET`, on both |

Redis also queues test runs and replays, by ID only. If it loses its data, waiting runs are
reported as failed and can be started again. Everything else in it is rebuilt
within seconds.

## Known limits

- One gateway process. The backend records which gateway owns a tunnel, but
  gateways do not forward requests to each other yet.
- HTTP and WebSocket only; no raw TCP tunnels.
- A recording covers one tab. Steps inside iframes and file uploads do not
  become test steps.
- The recorder does not run in applications whose Content-Security-Policy
  forbids scripts from their own address and uses no nonce.
- Playback loads images and styles from their original address, so those behind
  a private tunnel can be missing.
- Faults affect HTTP and WebSocket traffic that passes the gateway, for everybody at
  that address. Calls that an application makes by itself, for example to its
  database, are not affected.
- Behind Nginx with `infrastructure/nginx/devtunnel.conf`, visitors see its 502
  page instead of a broken connection. The production setup handles this.
- A replay sends JSON with its fields sorted and indented, so a signature over the
  original bytes no longer matches. Bodies over 32 KB, and other types, have to
  be entered again. WebSocket connections cannot be replayed.
- WebTransport and HTTP/2 to the local application are not supported.
- Response times are measured until the first byte, and grouped into buckets, so
  the P95 is an estimate.
