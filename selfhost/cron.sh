#!/usr/bin/env bash
# Vercel 크론 대신 서버 crontab이 부른다: selfhost/cron.sh teams | handover
#   CRON_SECRET은 app.env에서 읽어 헤더로만 보낸다(crontab 줄에 비밀값을 안 남기려고).
set -euo pipefail
cd "$(dirname "$0")"
secret=$(grep -m1 '^CRON_SECRET=' app.env | cut -d= -f2- | tr -d "\"'\r")
echo "$(date '+%F %T') cron $1: $(curl -sS -m 600 -H "Authorization: Bearer $secret" "http://127.0.0.1:8091/api/$1/cron")"
