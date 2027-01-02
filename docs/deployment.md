# Deployment

One Linux server runs everything in containers, from
[`infrastructure/docker/compose.yml`](../infrastructure/docker/compose.yml).

**Not yet tried on a real server.** `make test-production` starts the same
containers on one computer and uses them: sign-in, tunnel, network lab, replay,
browser test, monitoring, restart and restore from a backup. It uses local
accounts and its own certificates, so real DNS, Let's Encrypt and Supabase are
the parts to check first.

## Hosting the dashboard on Vercel

The Next.js project root is `apps/dashboard`. A successful build covers the
dashboard only. Sign-in needs the FastAPI service, PostgreSQL, Redis and the
production authentication settings. Tunnels also need the gateway. If you
want the whole stack on one machine, follow the Docker instructions below.

### Run the backend on your Linux server

Use Docker Compose 2.24.4 or later. The [Vercel overlay](../infrastructure/docker/compose.vercel.yml)
runs the existing services without a second Next.js instance. Nginx sends the
API host to FastAPI, with a separate token for requests from the dashboard.

1. Point `api.example.org`, `tunnels.example.org` and `*.tunnels.example.org`
   to your server. Replace these names with yours. Keep the dashboard on
   Vercel, outside the tunnel domain. Open TCP 80 and 443 for Nginx.
2. Obtain certificates using the DNS challenge in the certificates section
   below. One certificate must cover `tunnels.example.org` and
   `*.tunnels.example.org`, the other must cover `api.example.org`. Use the
   corresponding names for the directories under `/etc/letsencrypt/live/`.
   Vercel handles the dashboard certificate.
3. Set the Supabase site URL to the dashboard HTTPS origin. Follow the
   Supabase signing key and email settings below.
4. In a fresh checkout on the server, run the commands below. Replace
   `my-app.vercel.app` with the production dashboard hostname. The third
   hostname selects the Vercel overlay in the generated private `.env`.

```sh
cd infrastructure/docker
./init-env.sh tunnels.example.org my-app.vercel.app api.example.org
nano .env  # fill in SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
docker compose config --quiet
docker compose up --detach --build --wait
docker compose ps
curl -fsS https://api.example.org/healthz
curl -fsS https://tunnels.example.org/healthz
```

Both health checks should return an OK status. Keep `.env` on your server
and back it up privately. Run subsequent Compose commands in the same folder.
Never post this file, the output of plain `docker compose config`, or any
secret in chat. Use the settings below to connect the dashboard. Only
`/healthz` is public on the API host. Requests under `/api/v1/` require
the proxy token, and authenticated routes also require a user session.
The gateway, worker and database credentials stay on the server.

### Connect the dashboard

For a separately hosted API, set these **server-side** variables in the
dashboard project, then redeploy the affected environment.

| Variable | Example | Purpose |
| --- | --- | --- |
| `DEVTUNNEL_API_URL` | `https://api.example.org` | HTTPS address of the DevTunnel FastAPI service reachable from the dashboard server |
| `DEVTUNNEL_API_TOKEN` | Copy privately from the server's `.env` | Required only for the Vercel overlay. Store as a sensitive Production variable and keep it out of browser code. |
| `DEVTUNNEL_DASHBOARD_URL` | `https://my-app.vercel.app` | Exact browser origin allowed to submit forms, including the scheme |

Use a dashboard build with proxy token support. A direct request without the
token to `https://api.example.org/api/v1/me` should return HTTP 403. If the
dashboard also receives a proxy 403, check that the two token values match
and that the dashboard was redeployed after saving them.

The dashboard appends `/api/v1` itself. Use a trusted API address because it
receives sign-in credentials. A Supabase project URL, the Go gateway, the
dashboard itself and your laptop's localhost each point to a different service.
The default Docker setup keeps FastAPI private at `http://backend:8000`.
Vercel needs its own route to that service. Keep internal gateway routes,
databases and storage private.

Set the same dashboard URL on FastAPI for invitations and in Supabase for
email links. Scope production values to Production. For Preview, use a test
backend. When the dashboard URL is unset and Vercel system variables are
enabled, the dashboard uses the branch URL on previews or the project domain
in production, falling back to the deployment URL. Use the matching address
in the browser.

Check `GET /healthz` on the API from a network with access to it. FastAPI
returns `{"status":"ok"}` after checking PostgreSQL and Redis. Then sign in
and open a workspace. A response mentioning a missing setting means the
dashboard rejected its configuration before sending credentials. An
unreachable backend means the connection failed or timed out. Check the API
service, DNS, TLS and network access. An HTML response or redirect usually
means the URL points to a website or access screen.

Run the local session checks from the repository root after building the dashboard.

```sh
node --test tests/dashboard/session.test.mjs
```

## What you need

- A Linux server with 4 GB of memory and Docker with Compose 2.24 or later.
  Idle, everything together used about 750 MB. Each running browser test may
  use 2 GB more, and two can run at once.
- Two domains: one for the tunnels, and a **different** one for the dashboard.
  A subdomain of the tunnel domain is not enough, because pages behind tunnels
  could then set the dashboard's cookies.
- A DNS provider that certbot supports.
- A [Supabase](https://supabase.com/) project, for accounts.

The examples use `devtunnel.example` and `devtunnel-dashboard.example`.

## 1. DNS and firewall

Point `devtunnel.example`, `*.devtunnel.example` and
`devtunnel-dashboard.example` at the server. Open TCP ports 22, 80 and 443.
Docker opens the last two by itself, past `ufw`.

## 2. Certificates

Tunnel names are created on demand, so they need a wildcard certificate. Let's
Encrypt issues these only through a DNS challenge. For example, with Cloudflare:

```sh
for d in devtunnel.example devtunnel-dashboard.example; do
  certbot certonly --dns-cloudflare \
    --dns-cloudflare-credentials /etc/letsencrypt/cloudflare.ini \
    --deploy-hook 'docker exec devtunnel-production-nginx-1 nginx -s reload' \
    -d "$d" -d "*.$d"
done
```

The first run of the hook fails, because Nginx is not running yet. That does no
harm. It is what makes Nginx use renewed certificates later.

## 3. Supabase

- Use asymmetric JWT signing keys. Tokens signed with the legacy shared secret
  are refused.
- Set the site URL to `https://devtunnel-dashboard.example`.
- Keep e-mail confirmation on: invitations rely on the address being real.

## 4. Start

```sh
git clone https://github.com/sury24-alt/devtunnel
cd devtunnel/infrastructure/docker
./init-env.sh devtunnel.example devtunnel-dashboard.example
nano .env          # add the two Supabase values
docker compose up --detach --build --wait
```

`init-env.sh` fills `.env` with random secrets. Keep a copy of that file
somewhere safe. The first build downloads several GB, mostly the browser that
runs tests.

After a release, the images can be downloaded instead of built. Set
`DEVTUNNEL_VERSION=v1.0.0` in `.env` and leave out `--build`. GitHub keeps new
packages private, so either make them public or run `docker login ghcr.io` first.

## 5. Check

```sh
docker compose ps                                   # all running and healthy
curl https://devtunnel.example/healthz              # {"status":"ok","tunnels":0}
```

Open the dashboard, create a workspace and a key, and expose a port from your
computer. Then replay a request and run a test: both go from the server to its
own public address, which some hosting networks block.

## Monitoring

Prometheus and Grafana run by default. Grafana listens only on the server, so
open a tunnel and then <http://localhost:3000>, as `admin` with the
`GRAFANA_PASSWORD` from `.env`:

```sh
ssh -L 3000:127.0.0.1:3000 you@devtunnel.example
```

Seven alert rules are in
[`infrastructure/prometheus/alerts.yml`](../infrastructure/prometheus/alerts.yml).
They show up in Grafana, but **nothing sends them to you yet**: that needs an
Alertmanager. Free disk space and certificate expiry are
not measured. An outside service that opens `/healthz` would also notice when
the whole server is down.

## Backups

PostgreSQL holds everything that matters. Recordings and screenshots, which are
deleted after 30 days anyway, are in the `storage` volume.

```sh
# Every night, from cron. Copy the file to another machine.
docker compose exec -T postgres pg_dump -U devtunnel -Fc devtunnel > devtunnel.dump

# Restore. This replaces the database.
docker compose stop gateway backend worker dashboard
docker compose exec -T postgres dropdb -U devtunnel --force devtunnel
docker compose exec -T postgres createdb -U devtunnel devtunnel
docker compose exec -T postgres pg_restore -U devtunnel -d devtunnel < devtunnel.dump
docker compose up --detach --wait
```

## Updates

Make a backup, then:

```sh
git pull
docker compose up --detach --build --wait
```

This also updates the database. Tunnels drop while the gateway restarts, and
the CLIs reconnect by themselves. To go back, check out the previous version
and restore the backup; there are no tested downgrades.

## When something is wrong

| Sign | Look at |
|---|---|
| A container restarts again and again | `docker compose logs NAME` |
| 502 at a tunnel's address, without "DevTunnel:" in it | The gateway is down |
| "The tunnel closed before the application responded" | The developer's CLI or application |
| New tunnels are refused, old ones work | The backend, PostgreSQL or Redis |
| Tests stay "queued" | The worker, and `DOCKER_GID` in `.env` |
| Everybody has to use new links | `SIGNING_SECRET` changed |

To end an abusive tunnel, delete its workspace's access in the database: there
is no operator page yet.

```sh
docker compose exec postgres psql -U devtunnel -c \
  "update api_keys set revoked_at = now() where workspace_id = (select workspace_id from hostnames where name = 'bad-name')"
```

Its tunnels end within seconds.

## Without containers

The gateway is one program and can serve TLS itself. That is enough for tunnels
alone, without accounts or a dashboard:

```sh
devtunnel-gateway serve \
  --public-url https://devtunnel.example \
  --data-dir /var/lib/devtunnel \
  --listen :443 --http-redirect :80 \
  --tls-cert /etc/letsencrypt/live/devtunnel.example/fullchain.pem \
  --tls-key /etc/letsencrypt/live/devtunnel.example/privkey.pem \
  --region India
devtunnel-gateway keys create --user alice --data-dir /var/lib/devtunnel
devtunnel-gateway keys revoke KEY_ID --data-dir /var/lib/devtunnel
```

Run it as its own user, with read access to the certificate and
`CAP_NET_BIND_SERVICE`. Renewed certificates and changed keys are picked up
without a restart. Back up the data directory and keep it private: it holds the
signing secret. For Nginx in front of it, see
[`infrastructure/nginx/devtunnel.conf`](../infrastructure/nginx/devtunnel.conf).
