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

## 4. Keys

```sh
devtunnel-gateway keys create --user alice --data-dir /var/lib/devtunnel
devtunnel-gateway keys revoke KEY_ID --data-dir /var/lib/devtunnel
```

A running gateway notices changes within 2 seconds. Run these as the same user
as the gateway, so that it can read the file.

Back up the data directory and keep it private: it holds the signing secret.

`GET https://devtunnel.example/healthz` reports the gateway's state.
