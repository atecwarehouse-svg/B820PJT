#!/usr/bin/env bash
# 서버에서 1회: selfhost/.env(비밀값) 만들기. 값은 서버에서 새로 만들고 화면·기록에 안 남긴다.
#   사용: selfhost/setup-env.sh <duckdns 도메인> <외부 포트>   예) setup-env.sh atec-pjtphoto.duckdns.org 9000
set -euo pipefail
cd "$(dirname "$0")"
[ -e .env ] && { echo ".env가 이미 있습니다(DB 비밀번호가 바뀌면 안 되므로 덮어쓰지 않음)."; exit 1; }
[ $# -eq 2 ] || { echo "사용: $0 <도메인> <포트>"; exit 1; }
read -rsp "DuckDNS token: " DUCK; echo

rnd() { openssl rand -hex 24; }
b64() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
JWT_SECRET=$(rnd)
jwt() { # PostgREST용 HS256 토큰(만료 없음) — Supabase 키와 같은 모양
  local h p; h=$(printf '{"alg":"HS256","typ":"JWT"}' | b64); p=$(printf '{"role":"%s","iss":"selfhost"}' "$1" | b64)
  printf '%s.%s.%s' "$h" "$p" "$(printf '%s.%s' "$h" "$p" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64)"
}
umask 077
cat > .env <<EOF
COMPOSE_PROFILES=https
DB_PASSWORD=$(rnd)
AUTHENTICATOR_PASSWORD=$(rnd)
JWT_SECRET=$JWT_SECRET
SERVICE_ROLE_KEY=$(jwt service_role)
ANON_KEY=$(jwt anon)
SITE_DOMAIN=$1
HTTPS_PORT=$2
DUCKDNS_TOKEN=$DUCK
EOF
echo ".env 만듦($(wc -l < .env)줄, 본인만 읽기 가능)"
