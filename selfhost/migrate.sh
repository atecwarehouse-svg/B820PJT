#!/usr/bin/env bash
# Supabase → 회사 서버 DB 옮기기(전환 당일, 저장 중지 뒤 1회). 다시 실행하면 행 수 비교만 한다(--check).
#   사용: selfhost/migrate.sh          (덤프+복원+스키마 노출+행 수 비교)
#         selfhost/migrate.sh --check  (행 수 비교만 — 리다이렉트 뒤 늦게 들어온 저장 확인용)
# Supabase DB 비밀번호는 화면에 안 보이게 입력받고 기록에 안 남긴다(회사 서버 규칙).
set -euo pipefail
cd "$(dirname "$0")"
REF=$(grep -m1 '^SUPABASE_PROJECT_REF=' app.env 2>/dev/null | cut -d= -f2- | tr -d "\"'\r" || true)
[ -n "$REF" ] || read -rp "Supabase 프로젝트 ref(주소 https://<ref>.supabase.co 의 <ref>): " REF
DUMP="$HOME/b820-dump.sql" # 저장소 밖(빌드 이미지에 안 들어가게). 검증 끝나면 지운다
PG="docker run --rm -i -e PGPASSWORD postgres:17"
local_psql() { docker compose exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

read -rsp "Supabase DB 비밀번호: " PGPASSWORD; echo; export PGPASSWORD
HOST=""
for h in aws-1-ap-southeast-2 aws-0-ap-southeast-2; do
  if $PG psql -h "$h.pooler.supabase.com" -p 5432 -U "postgres.$REF" -d postgres -qAtc 'select 1' >/dev/null 2>&1; then HOST="$h.pooler.supabase.com"; break; fi
done
[ -n "$HOST" ] || { echo "Supabase 접속 실패(비밀번호 확인)"; exit 1; }
remote_psql() { $PG psql -h "$HOST" -p 5432 -U "postgres.$REF" -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

# 프로젝트 스키마 = public.projects의 slug 중 실제 있는 스키마
SCHEMAS=$(remote_psql -c "select string_agg(nspname, ' ' order by nspname) from pg_namespace where nspname in (select slug from public.projects)")
echo "스키마: public $SCHEMAS"

COUNT_SQL="select table_schema||'.'||table_name||' '||(xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
  from information_schema.tables where table_type='BASE TABLE' and table_schema = any(string_to_array('public $SCHEMAS', ' ')) order by 1"

if [ "${1:-}" != "--check" ]; then
  if [ "$(local_psql -c "select to_regclass('public.projects') is not null")" = "t" ]; then
    echo "이미 복원된 DB입니다. 다시 하려면 먼저 비우세요(README '처음부터 다시')."; exit 1
  fi
  echo "덤프 중..."
  args=(-n public); for s in $SCHEMAS; do args+=(-n "$s"); done
  $PG pg_dump -h "$HOST" -p 5432 -U "postgres.$REF" -d postgres --no-owner "${args[@]}" > "$DUMP"
  echo "덤프 $(du -h "$DUMP" | cut -f1). 복원 중..."
  # "schema public already exists" 1건은 정상 — 그 외 오류만 보여 준다
  docker compose exec -T db psql -U postgres -d postgres -q < "$DUMP" 2>&1 | grep -E "ERROR" | grep -v 'schema "public" already exists' || true
  local_psql -c "alter role authenticator set pgrst.db_schemas = 'public, graphql_public$(for s in $SCHEMAS; do printf ', %s' "$s"; done)'" -c "notify pgrst, 'reload config'"
  docker compose restart rest >/dev/null
fi

echo "행 수 비교(Supabase ↔ 서버)..."
diff <(remote_psql -c "$COUNT_SQL") <(local_psql -c "$COUNT_SQL") && echo "검증 통과: 모든 표 행 수 일치" || echo "↑ 다른 표 있음(< Supabase, > 서버)"
