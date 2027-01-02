#!/bin/sh
# Creates .env with new secrets: ./init-env.sh devtunnel.example devtunnel-dashboard.example
set -eu
cd "$(dirname "$0")"
[ $# -eq 2 ] || [ $# -eq 3 ] || { echo "usage: $0 TUNNEL_DOMAIN DASHBOARD_DOMAIN [API_DOMAIN]" >&2; exit 1; }
for domain in "$@"; do
    case "$domain" in
        ""|*[!a-z0-9.-]*|.*|*.|*..*|-*|*-|*.-*|*-.*) echo "use lowercase DNS names without a scheme or port" >&2; exit 1 ;;
    esac
done
[ ! -e .env ] || { echo ".env exists already; its secrets are in use" >&2; exit 1; }
case "$2" in "$1"|*."$1") echo "the dashboard must not be under $1" >&2; exit 1 ;; esac

if [ $# -eq 3 ]; then
    case "$3" in "$1"|*."$1"|"$2") echo "use a separate API host outside the tunnel namespace" >&2; exit 1 ;; esac
fi

umask 077
gid=$(stat -c %g /var/run/docker.sock)
trap 'rm -f .env.new' EXIT
sed -e "s/^TUNNEL_DOMAIN=.*/TUNNEL_DOMAIN=$1/" -e "s/^DASHBOARD_DOMAIN=.*/DASHBOARD_DOMAIN=$2/" \
    -e "s/^DOCKER_GID=.*/DOCKER_GID=$gid/" .env.example > .env.new
for name in SIGNING_SECRET GATEWAY_TOKEN POSTGRES_PASSWORD S3_SECRET_KEY GRAFANA_PASSWORD; do
    secret=$(openssl rand -hex 32)
    sed -i "s/^$name=.*/$name=$secret/" .env.new
done
if [ $# -eq 3 ]; then
    token=$(openssl rand -hex 32)
    printf '\nCOMPOSE_FILE=compose.yml:compose.vercel.yml\nAPI_DOMAIN=%s\nDEVTUNNEL_API_TOKEN=%s\n' "$3" "$token" >> .env.new
fi
mv .env.new .env
echo "Created $(pwd)/.env. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to it."
