# DevTunnel

Secure remote development, collaborative debugging and network testing.

**Status: phase 1 of 5.** The tunneling core works: a Go CLI, a gateway and
the protocol between them. The dashboard, control plane, bug recording and
network lab are not built yet. No AI services are used.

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

## Try it on one machine

Needs Go 1.27 or later.

```sh
make build
bin/devtunnel-gateway keys create --user you      # prints an API key once
bin/devtunnel-gateway serve --dev-tls             # leave this running
```

In a second terminal, with your application running on port 3000:

```sh
bin/devtunnel login --server https://devtunnel.localhost:8443 \
  --ca-file .devtunnel-gateway/dev-ca.pem         # asks for the key
bin/devtunnel expose --port 3000 --name demo
```

Open the printed link. The browser warns about the certificate, because
`--dev-tls` creates a private one. Sharing with other people needs a server
and a domain: see [docs/deployment.md](docs/deployment.md).

## Commands

| Command | Purpose |
|---|---|
| `devtunnel login --server URL` | Check and save an API key |
| `devtunnel expose --port N [--name X] [--public]` | Open a tunnel |
| `devtunnel share NAME --ttl 1h` | Create another access link |
| `devtunnel whoami`, `devtunnel logout` | Show or delete the login |
| `devtunnel-gateway serve` | Run the gateway |
| `devtunnel-gateway keys create`, `list`, `revoke` | Manage API keys |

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
make test    # vet and all tests, with the race detector
make fuzz    # fuzz the protocol decoder
make bench   # about 1 minute
```

| Path | Contents |
|---|---|
| `agent/` | CLI: commands, login, connection, forwarding to the local port |
| `gateway/` | Public server: protocol, routing, proxy, security |
| `tests/` | Integration, security, end-to-end and performance tests |
| `infrastructure/nginx/` | Optional reverse proxy configuration |
| `docs/` | [Architecture](docs/architecture.md), [protocol](docs/protocol.md), [threat model](docs/threat-model.md), [deployment](docs/deployment.md) |
