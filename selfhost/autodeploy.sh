#!/usr/bin/env bash
# 자동 배포 — main에 새 커밋이 올라오면 받아서 web만 다시 빌드(예전 Vercel 자동 배포처럼). crontab에서 2분마다.
#   새 커밋 없으면 아무것도 안 하고 기록도 안 남긴다. 실패한 커밋은 다시 시도하지 않는다(다음 커밋을 기다림).
#   compose.yml·Caddy 등 web 밖의 변경은 수동: cd ~/B820PJT/selfhost && docker compose up -d --build
set -euo pipefail
cd "$(dirname "$0")/.."
exec 9>/tmp/b820-autodeploy.lock
flock -n 9 || exit 0 # 이전 빌드가 아직 도는 중

git fetch -q origin main
want=$(git rev-parse origin/main)
TRIED="$HOME/.b820-deploy-tried"
[ "$want" = "$(cat "$TRIED" 2>/dev/null)" ] && exit 0
echo "$want" > "$TRIED"

echo "$(date '+%F %T') 배포 시작 ${want:0:7}"
git merge -q --ff-only origin/main
cd selfhost
old=$(docker compose images -q web 2>/dev/null | head -1)
if GIT_SHA=$want docker compose up -d --build web > /tmp/b820-build.log 2>&1; then
  new=$(docker compose images -q web 2>/dev/null | head -1)
  # 우리 앱의 이전 이미지만 지운다(디스크 누적 방지). prune은 회사 서버 금지라 쓰지 않음
  [ -n "$old" ] && [ "$old" != "$new" ] && docker image rm "$old" >/dev/null 2>&1 || true
  echo "$(date '+%F %T') 배포 완료 ${want:0:7}"
else
  echo "$(date '+%F %T') 배포 실패 ${want:0:7} — 기존 화면 유지. 마지막 기록:"
  tail -15 /tmp/b820-build.log
fi
