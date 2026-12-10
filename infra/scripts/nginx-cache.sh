#!/usr/bin/env bash
# One-time fix for the LIVE box (2026-12-10): nginx sent the app's index page with no
# Cache-Control at all, so browsers cached it heuristically (a fraction of its age since
# Last-Modified). After a deploy, a returning or still-open browser could keep loading the
# old index.html — and with it the old app — until a hard reload. Same file that
# user-data.sh.tftpl now writes on a fresh box.
#
# What it sets, by request path ($uri is the path after try_files / index, so every app
# route that falls back to index.html counts as /index.html):
#   /index.html  -> Cache-Control: no-cache   (always revalidated; a 304 when unchanged)
#   /assets/*    -> cached for ten years      (Vite puts a content hash in every name)
#   anything else (API, /website-api, icons, manifest) -> left exactly as before
# `expires` rather than `add_header`: an add_header at http level is dropped by any
# server or location that has an add_header of its own, while expires inherits normally.
#
# Safe to run more than once. Writes a separate conf.d file (certbot's rewrite of the site
# file never touches it), then reloads ONLY if `nginx -t` passes — on a bad config the file
# is removed again and the running server is left exactly as it was.
#
# Run it on the box through SSM, from a machine logged in to the client account:
#   aws sso login --profile prime-client
#   aws ssm send-command --profile prime-client --region us-east-1 \
#     --instance-ids i-0412241c8f6d080a1 --document-name AWS-RunShellScript \
#     --parameters "$(jq -Rs '{commands: [.]}' < infra/scripts/nginx-cache.sh)" \
#     --comment "nginx cache headers"
#
# (Passing the list as `commands="[...]"` shorthand sends the script as one line with
# literal \n in it, and the box fails at the shebang; full JSON for --parameters works.)
#
# Undo: rm /etc/nginx/conf.d/prime-cache.conf && nginx -t && systemctl reload nginx
set -eu
CONF=/etc/nginx/conf.d/prime-cache.conf
cat >"$CONF" <<'NGINX'
map $uri $prime_expires {
    default      off;
    /index.html  -1;
    ~^/assets/   max;
}
expires $prime_expires;
NGINX
if nginx -t; then
  systemctl reload nginx
  echo "cache headers enabled"
else
  rm -f "$CONF"
  echo "nginx -t failed; change removed, nothing reloaded" >&2
  exit 1
fi
