#!/usr/bin/env bash
# 매일 백업: DB(pg_dump) + 양식 엑셀(data/) → ~/b820-backup/YYYY-MM-DD/ , 14일 지난 폴더 자동 삭제.
#   사진은 구글 드라이브라 여기 없음. 같은 디스크라 서버 고장엔 무력 → 가끔 다른 곳(NAS 등)으로 복사 권장.
set -euo pipefail
cd "$(dirname "$0")"
DEST_ROOT="$HOME/b820-backup"
dest="$DEST_ROOT/$(TZ=Asia/Seoul date +%F)"
mkdir -p "$dest"

# 임시 파일에 쓰고 성공해야 이름 변경 → 반쪽 백업 방지
docker compose exec -T db pg_dump -U postgres postgres | gzip > "$dest/db.sql.gz.tmp"
mv "$dest/db.sql.gz.tmp" "$dest/db.sql.gz"
tar czf "$dest/data.tar.gz.tmp" data
mv "$dest/data.tar.gz.tmp" "$dest/data.tar.gz"

find "$DEST_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +

# 크론 실행 기록은 최근 2000줄만(로그 무한 누적 금지 — 회사 서버 규칙)
LOG="$HOME/b820-cron.log"
if [ -f "$LOG" ]; then tail -n 2000 "$LOG" > "$LOG.tmp" && cat "$LOG.tmp" > "$LOG" && rm -f "$LOG.tmp"; fi

echo "$(date '+%F %T') 백업 완료: $dest ($(du -sh "$dest" | cut -f1))"
