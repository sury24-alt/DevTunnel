# DevTunnel

Secure remote development, collaborative debugging and network testing.

**Status: phase 2 of 5.** The tunneling core, the team workspace and the
dashboard work. Bug recording, the network lab and request replay are not built
yet. No AI services are used.

## What works today

- `devtunnel expose` gives a local port a public HTTPS address, with no router changes.
- Many requests share one WebSocket connection, with per-request flow control,
  so one slow download does not hold up the others.
- WebSockets, server-sent events, large uploads and downloads pass through.
  Next.js hot reload was checked in Chrome.
- Tunnels are private by default. Visitors need an expiring access link;
  `--public` opens a tunnel to everyone.
- API keys can be revoked, which ends their tunnels within seconds.
- The CLI reconnects by itself and keeps the same address.
- Workspaces: a team shares one address, and each path leads to one person's
  computer. `/` can go to Ann's frontend and `/api` to Bob's backend, without
  CORS settings.
- A dashboard for tunnels, routing, team roles, API keys, traffic and an audit
  log. Removing a person ends their tunnels within seconds.

## Run it on your computer

Needs Go 1.27, Node.js 22, Python 3.12 or later, and Docker.

```sh
python3 scripts/dev.py
```

The first run takes a few minutes. It creates `.env` with random secrets, starts
PostgreSQL and Redis in Docker, and runs the backend, gateway and dashboard.
Then:

1. Open <http://localhost:3001>, create an account and a workspace.
2. Under **API keys**, create a key. Run the login command it shows, using
   `bin/devtunnel`, and paste the key.
3. With your application on port 3000, run
   `bin/devtunnel expose --port 3000 --name my-web`.
4. Under **Routing**, send `/` to that tunnel. **Open** on the overview page
   then shows your application at the shared address.

Use Chrome, Edge or Firefox: they resolve `*.localhost` addresses by
themselves. To share with people on other computers you need a server and a
domain: see [docs/deployment.md](docs/deployment.md).

### Only the tunnel, without accounts

The gateway also runs alone, with keys in a local file:

```sh
make build
bin/devtunnel-gateway keys create --user you      # prints an API key once
bin/devtunnel-gateway serve --dev-tls             # leave this running
bin/devtunnel login --server https://devtunnel.localhost:8443 \
  --ca-file .devtunnel-gateway/dev-ca.pem         # in a second terminal
bin/devtunnel expose --port 3000 --name demo
```

The browser warns about the certificate, because `--dev-tls` creates a private
one.

## Commands

| Command | Purpose |
|---|---|
| `devtunnel login --server URL` | Check and save an API key |
| `devtunnel expose --port N [--name X] [--public]` | Open a tunnel |
| `devtunnel share NAME --ttl 1h` | Create another access link |
| `devtunnel whoami`, `devtunnel logout` | Show or delete the login |
| `devtunnel-gateway serve` | Run the gateway |
| `devtunnel-gateway keys create`, `list`, `revoke` | Manage API keys in standalone mode |

### Development servers that check the host

Some development servers refuse unknown hostnames.

- **Next.js** needs `allowedDevOrigins: ['demo.your-domain']` in
  `next.config.js`, or hot reload does not connect.
- For servers that check only the `Host` header, use
  `devtunnel expose --host-header rewrite`.

## Measured performance

See [docs/benchmarks.md](docs/benchmarks.md). These are results from one
machine over loopback, not from a public deployment.

## Development

```sh
make test    # Go: vet and all tests, with the race detector
.venv/bin/python -m pip install -r backend/requirements-dev.txt
make test-backend    # Python, and backend + gateway + CLI together
make fuzz    # fuzz the protocol decoder
make bench   # about 1 minute
```

| Path | Contents |
|---|---|
| `agent/` | CLI: commands, login, connection, forwarding to the local port |
| `gateway/` | Public server: protocol, routing, proxy, security, link to the backend |
| `backend/` | FastAPI control plane: accounts, workspaces, names, routes, traffic |
| `apps/dashboard/` | Next.js dashboard |
| `scripts/dev.py` | Runs everything on one computer |
| `tests/` | Integration, security, end-to-end and performance tests |
| `infrastructure/nginx/` | Optional reverse proxy configuration |
| `docs/` | [Architecture](docs/architecture.md), [API](docs/api-reference.md), [protocol](docs/protocol.md), [threat model](docs/threat-model.md), [deployment](docs/deployment.md) |
