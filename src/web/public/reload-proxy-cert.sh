#!/bin/sh
set -eu

proxy=loom-web-proxy.service
systemctl is-active --quiet "$proxy" || exit 0

expected=$(openssl x509 -in /etc/letsencrypt/live/8.134.166.10/fullchain.pem -noout -fingerprint -sha256)
served=$(timeout 5 openssl s_client -connect 127.0.0.1:10443 -noservername </dev/null 2>/dev/null \
    | openssl x509 -noout -fingerprint -sha256)
[ "$expected" != "$served" ] || exit 0

exec systemctl reload "$proxy"
