# DevTunnel

Share the app on your laptop through an HTTPS address, debug it together with
your team, and test how it behaves on a bad network.

DevTunnel is a **full-stack web application with a command-line tool**:

| Part | What it does | Built with |
|---|---|---|
| Dashboard | The website: workspaces, tunnels, routing, recordings, requests, network lab | Next.js, TypeScript |
| Backend | Accounts, teams, permissions and the API behind the dashboard | Python, FastAPI, PostgreSQL, Redis |
| Gateway | Receives visitors and passes their requests to the right laptop | Go, WebSocket |
| CLI | `devtunnel`, which a developer runs next to their application | Go |
| Worker | Runs generated browser tests in containers, and replays requests | Python, Celery, Playwright, Docker |

```mermaid
flowchart LR
  visitor([Visitor]) -- HTTPS --> gateway[Gateway]
  gateway <-- one WebSocket --> cli[CLI on your laptop]
  cli --> app[Your app, localhost:3000]
  you([You]) --> dashboard[Dashboard] --> backend[Backend]
  gateway <--> backend
  backend --> data[(PostgreSQL, Redis, S3)]
  backend --> worker[Worker]
```

**Status:** all five phases are built. The production containers have been run
and tested on one computer, but not yet on a public server or with a real
Supabase project. No AI services are used.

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
- Bug recording: a tester opens a link, presses **Start recording** and shows
  the bug. The team plays it back next to the errors and requests behind it. The
  application needs no changes.
- Request inspection, off until an admin turns it on. Passwords, tokens and
  cookies are removed before anything is stored.
- A recording becomes a Playwright test by fixed rules. After someone approves
  its steps, it runs in a container without network access of its own, and
  returns the result, a screenshot and a trace.
- Network lab: slow answers, slow connections, timeouts, lost and interrupted
  connections, and HTTP errors such as 429, 500 and 503, for chosen paths and a
  share of the requests. Each ends by itself, after an hour at most.
- Request replay: sends an inspected request again, to the same or another
  tunnel, and lists what changed in the answer.
- Production setup for one server with Docker Compose: Nginx, TLS, monitoring
  with Prometheus and Grafana, and tested backups.

## Run it on your computer

No server, domain or credit card is needed.

### 1. Install these once

[Git](https://git-scm.com/downloads), [Go 1.27](https://go.dev/dl/),
[Node.js 22](https://nodejs.org/en/download),
[Python 3.12 or later](https://www.python.org/downloads/) and
[Docker Desktop](https://www.docker.com/products/docker-desktop/) (on Linux,
Docker Engine with Compose). Start Docker before the next step.

### 2. Start DevTunnel

In any terminal, including the one inside VS Code or Antigravity:

```sh
git clone https://github.com/sury24-alt/devtunnel
cd devtunnel
python scripts/dev.py       # macOS and Linux: python3 scripts/dev.py
```

The first run takes a few minutes. It creates `.env` with random secrets, starts
PostgreSQL, Redis and file storage in Docker, and runs the backend, gateway,
worker and dashboard. Wait for `DevTunnel is running`. Ctrl+C stops it, and
`docker compose stop` stops the databases.

### 3. Share an application

The CLI is `bin/devtunnel`. On Windows, write `.\bin\devtunnel.exe` instead.

1. Open <http://localhost:3001>, create an account and a workspace.
2. Under **API keys**, create a key. In a second terminal, run the login command
   it shows and paste the key.
3. With your application on port 3000, run
   `bin/devtunnel expose --port 3000 --name my-web`.
4. Under **Routing**, send `/` to that tunnel. **Open** on the overview page
   then shows your application at the shared address.

### 4. Try the rest

- **Bug recordings:** press **Record a bug** and open the link. When the
  recording is saved, **Generate test** turns it into a test. The first test run
  takes longer, because it downloads the browser image (about 1 GB).
- **Network lab:** press **Simulate a failure** and use your application.
- **Requests:** turn inspection on, use your application, open a request and
  press **Send again**.

Use Chrome, Edge or Firefox: they resolve `*.localhost` addresses by
themselves. To share with people on other computers you need a server and a
domain: see [docs/deployment.md](docs/deployment.md).

### If it does not start

| Message | What to do |
|---|---|
| `Please install: ...` | Install what it names, then open a new terminal |
| `Please use Python 3.12 or later` | Check `python --version` |
| Cannot connect to the Docker daemon | Start Docker Desktop and wait until it is running |
| A port is already in use | Stop the program that uses it. DevTunnel needs 3001, 5432, 6379, 8000, 8080 and 8333 |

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

On one machine with 4 CPU cores, over loopback:

| Measurement | Result |
|---|---|
| Tunnels open at once | 50 of 50 reachable |
| Requests in flight at once | 100, all successful |
| Added by the gateway at P95, at 500 requests/s | 0.6 ms alone |
| All 50 CLIs connected again after a gateway crash | within 2.6 to 2.9 s |

These are not results of a public deployment, where distance adds to every
request. All numbers and the method: [docs/benchmarks.md](docs/benchmarks.md).

## Development

```sh
make test    # Go: vet and all tests, with the race detector
.venv-linux/bin/python -m pip install -r backend/requirements-dev.txt
make test-backend    # Python, and backend + gateway + CLI together
make recorder        # after changing sdk/browser-recorder
make fuzz    # fuzz the protocol decoder
make bench   # about 1 minute
make test-production     # starts the production containers and uses them
make bench-production    # measures them, about 2 minutes
```

`scripts/dev.py` always uses a deterministic per-platform virtualenv
(`.venv-win32`, `.venv-linux`, or `.venv-darwin`). Any legacy `.venv/` is left
untouched with no automatic migration or deletion. `make test-backend` selects
the matching platform virtualenv and interpreter (`bin/python` on Linux/macOS,
`Scripts/python.exe` on Windows; override with `VENV=...` or `PYTHON=...`).

GitHub Actions runs all tests on every pull request, the Go part also on macOS
and Windows, and looks for known vulnerabilities every week. Pushing a tag such
as `v1.0.0` publishes the CLI and the container images.

The tests of bug recording need Docker, and Chromium from
`.venv-linux/bin/python -m playwright install chromium`. To use another Chromium, put
its path in `DEVTUNNEL_TEST_CHROMIUM`.

| Path | Contents |
|---|---|
| `agent/` | CLI: commands, login, connection, forwarding to the local port |
| `gateway/` | Public server: protocol, routing, proxy, security, network lab, link to the backend |
| `backend/` | FastAPI control plane: accounts, workspaces, names, routes, traffic |
| `sdk/browser-recorder/` | Script that records a bug in the tester's browser |
| `workers/` | Test generator, and the worker that runs tests in containers and replays requests |
| `apps/dashboard/` | Next.js dashboard |
| `scripts/dev.py` | Runs everything on one computer |
| `tests/` | Integration, security, end-to-end, performance and production tests |
| `infrastructure/` | Production containers, Nginx, Prometheus and Grafana |
| `docs/` | [Architecture](docs/architecture.md), [API](docs/api-reference.md), [protocol](docs/protocol.md), [threat model](docs/threat-model.md), [deployment](docs/deployment.md), [benchmarks](docs/benchmarks.md) |
