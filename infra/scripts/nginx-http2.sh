#!/usr/bin/env bash
# One-time change for the LIVE box (2026-12-24): serve the tracker over HTTP/2.
#
# The site answered HTTP/1.1 only, so a browser could have six requests in flight and the
# rest waited. The Leads page makes ten calls at once: four of them sat in the queue for
# 210-240 ms each (measured 24 Dec 2026). HTTP/2 sends them all over one connection.
#
# The header limits matter as much as the switch. nginx before 1.19.7 (this box runs 1.18)
# ignores large_client_header_buffers on HTTP/2 and caps one header at 4 KB. The sign-in
# callback carries about 5 KB in its address, so without the two http2_max_* lines sign-in
# through Google would break while everything else looked fine.
#
# Safe to run more than once. It changes the running server only if `nginx -t` passes,
# then asks the server itself for a page over HTTP/2 and for a 6 KB address. If either
# check fails, the old file goes back and nginx is reloaded.
#
# Run it on the box through SSM the same way as nginx-cache.sh.
# Undo: cp /etc/nginx/prime-web.before-http2 /etc/nginx/sites-available/prime-web &&
#       rm -f /etc/nginx/conf.d/prime-http2.conf && nginx -t && systemctl reload nginx
set -eu
SITE=$(readlink -f "${SITE:-/etc/nginx/sites-enabled/prime-web}")
CONF=${CONF:-/etc/nginx/conf.d/prime-http2.conf}
BACKUP=${BACKUP:-/etc/nginx/prime-web.before-http2}
HOST=${HOST:-app.theprimedeveloper.com}

restore() {
  cp "$BACKUP" "$SITE"
  rm -f "$CONF"
  nginx -t && systemctl reload nginx
  echo "$1; old settings are back" >&2
  exit 1
}

if grep -qE 'listen [^;]*443 ssl[^;]* http2' "$SITE"; then
  echo "HTTP/2 is already on"
  exit 0
fi
# A copy outside sites-enabled and conf.d, so nginx never reads it as a second site.
cp "$SITE" "$BACKUP"
sed -i -E '/http2/! s/(listen [^;]*443 ssl)([^;]*);/\1 http2\2;/' "$SITE"
grep -qE '443 ssl http2' "$SITE" || restore "no 'listen 443 ssl' line found"
cat >"$CONF" <<'NGINX'
http2_max_field_size 32k;
http2_max_header_size 64k;
NGINX
nginx -t || restore "nginx -t failed"
systemctl reload nginx
sleep 1

ask() { curl -sk --http2 --max-time 10 --resolve "$HOST:443:127.0.0.1" -o /dev/null -w '%{http_version} %{http_code}' "https://$HOST$1" || true; }
long=$(head -c 6000 /dev/zero | tr '\0' 'a')
page=$(ask /); callback=$(ask "/auth/callback?check=$long"); api=$(ask /api/health)
echo "page: $page, long address: $callback, api: $api"
[ "$page" = "2 200" ] && [ "$callback" = "2 200" ] && [ "$api" = "2 200" ] || restore "HTTP/2 check failed"
echo "HTTP/2 is on"
