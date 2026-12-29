#!/bin/sh
# Creates .env with new secrets: ./init-env.sh devtunnel.example devtunnel-dashboard.example
set -eu
cd "$(dirname "$0")"
[ $# -eq 2 ] || { echo "usage: $0 TUNNEL_DOMAIN DASHBOARD_DOMAIN" >&2; exit 1; }
[ ! -e .env ] || { echo ".env exists already; its secrets are in use" >&2; exit 1; }
case "$2" in *."$1") echo "the dashboard must not be under $1" >&2; exit 1 ;; esac

umask 077
sed -e "s/^TUNNEL_DOMAIN=.*/TUNNEL_DOMAIN=$1/" -e "s/^DASHBOARD_DOMAIN=.*/DASHBOARD_DOMAIN=$2/" \
    -e "s/^DOCKER_GID=.*/DOCKER_GID=$(stat -c %g /var/run/docker.sock)/" .env.example > .env.new
for name in SIGNING_SECRET GATEWAY_TOKEN POSTGRES_PASSWORD S3_SECRET_KEY GRAFANA_PASSWORD; do
    sed -i "s/^$name=.*/$name=$(openssl rand -hex 32)/" .env.new
done
mv .env.new .env
echo "Created $(pwd)/.env. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to it."
