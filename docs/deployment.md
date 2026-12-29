# Deployment

This guide has not yet been run on a real server. The Nginx configuration was
tested locally with a development certificate.

You need a Linux server, a domain, and a DNS provider that certbot supports.

## 1. DNS

Point both `devtunnel.example` and `*.devtunnel.example` at the server.

## 2. Certificate

Tunnel names are created on demand, so you need a wildcard certificate. Let's
Encrypt issues these only through a DNS challenge. For example, with Cloudflare:

```sh
certbot certonly --dns-cloudflare \
  --dns-cloudflare-credentials /etc/letsencrypt/cloudflare.ini \
  -d devtunnel.example -d '*.devtunnel.example'
```

## 3. Gateway

Run it as its own user, which needs read access to the certificate:

```sh
devtunnel-gateway serve \
  --public-url https://devtunnel.example \
  --data-dir /var/lib/devtunnel \
  --listen :443 --http-redirect :80 \
  --tls-cert /etc/letsencrypt/live/devtunnel.example/fullchain.pem \
  --tls-key /etc/letsencrypt/live/devtunnel.example/privkey.pem \
  --region India
```

Binding ports 80 and 443 without root needs `CAP_NET_BIND_SERVICE`. Renewed
certificates are picked up within 30 seconds, without a restart.

If Nginx already uses port 443, put it in front instead, with
[`infrastructure/nginx/devtunnel.conf`](../infrastructure/nginx/devtunnel.conf).

## 4. Keys, without the control plane

```sh
devtunnel-gateway keys create --user alice --data-dir /var/lib/devtunnel
devtunnel-gateway keys revoke KEY_ID --data-dir /var/lib/devtunnel
```

A running gateway notices changes within 2 seconds. Run these as the same user
as the gateway, so that it can read the file.

Back up the data directory and keep it private: it holds the signing secret.

`GET https://devtunnel.example/healthz` reports the gateway's state.

## 5. Control plane and dashboard

These steps have been run only on one development machine so far. Container
images and a full server setup are planned for phase 5.

You need PostgreSQL 16 or later, Redis, S3-compatible storage with a private
bucket, Docker for the test worker, and a Supabase project. In Supabase,
use asymmetric JWT signing keys: tokens signed with the legacy shared secret are
refused. Copy `.env.example` to `.env`, readable only by the service user, and
set:

| Variable | Value |
|---|---|
| `DEVTUNNEL_ENV` | `production` |
| `DEVTUNNEL_AUTH_MODE` | `supabase` |
| `DEVTUNNEL_SUPABASE_URL`, `DEVTUNNEL_SUPABASE_PUBLISHABLE_KEY` | From the Supabase project |
| `DEVTUNNEL_SIGNING_SECRET`, `DEVTUNNEL_GATEWAY_TOKEN` | Two different random values, for example from `openssl rand -hex 32` |
| `DEVTUNNEL_DATABASE_URL`, `DEVTUNNEL_REDIS_URL` | Your databases |
| `DEVTUNNEL_S3_ENDPOINT`, `DEVTUNNEL_S3_BUCKET`, `DEVTUNNEL_S3_ACCESS_KEY`, `DEVTUNNEL_S3_SECRET_KEY` | Your storage |
| `DEVTUNNEL_PUBLIC_URL` | `https://devtunnel.example` |
| `DEVTUNNEL_DASHBOARD_URL` | The dashboard's address, on a **different domain** from the tunnels |
| `DEVTUNNEL_API_URL` | `http://127.0.0.1:8000` |

With those variables set for all four processes:

```sh
alembic -c backend/alembic.ini upgrade head
uvicorn backend.main:app --port 8000
celery -A workers.app worker --pool threads --concurrency 2
devtunnel-gateway serve ... --control-plane-url http://127.0.0.1:8000
cd apps/dashboard && npm ci && npm run build && npm start
```

The worker must reach the public URL, to replay requests and run tests. It needs access to Docker, and builds the browser image on its first
run. Each running test may use 2 GB of memory and 2 CPUs.

Keep the backend off the internet: only the gateway and the dashboard talk to
it. Put a reverse proxy with TLS in front of the dashboard, and have it set
`X-Forwarded-For`. The backend trusts that header only from `127.0.0.1`; if the
others run elsewhere, list them in uvicorn's `--forwarded-allow-ips`.
