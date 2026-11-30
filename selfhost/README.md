# 회사 서버 자체 운영 (Supabase → Postgres + PostgREST)

앱 코드는 그대로 supabase-js를 쓴다. `POSTGREST_URL`이 있으면 `/rest/v1` 요청을 같은 도커망의 PostgREST로 돌리고,
`LOCAL_FILES_DIR`이 있으면 양식 엑셀(templates 버킷)을 디스크에 둔다(lib/supabase/server.ts). 사진은 원래 구글 드라이브.

구성: `db`(postgres:17) + `rest`(PostgREST) + `web`(앱, 크로미움·한글 폰트 포함). 비밀값은 `selfhost/.env`, 외부 키는 `selfhost/app.env`(둘 다 저장소 제외).

## 2026-11-26 리허설(내 PC) 결과 — 통과
- 덤프 복원: 52개 표 중 51개 행 수 일치, 1개(b800air.photos +1)는 덤프 뒤 현장 저장분
- 화면 10개 운영과 비교: 빌드 시각·현재 시각 외 차이 없음(대시보드 2,698/2,752)
- 진행현황 엑셀: B820 셀 전부 일치, B830은 덤프 뒤 완료 2대만 차이
- 컨테이너 크롬: 차량 PDF(/api/export/pdf, 드라이브 끊어서 사진 없이)·노선 스크린샷 정상 / DB 쓰기·되돌리기 정상 / `npx tsx scripts/check-local-storage.ts` 통과
- 프로젝트 스키마 생성·삭제 RPC(service_role로 PostgREST 노출 목록 자동 추가·제거) 정상 — Supabase 관리 API 폴백 불필요
- 일부러 안 해 본 것: 구글 드라이브(사진 보기·저장·삭제), 팀즈·메일 발송, 크론


## 회사 서버 운영 (2026-11-30~)
- 주소: **https://atec-pjtphoto.duckdns.org:5000** (DuckDNS → 회사 서버, 방화벽에서 열려 있던 5000번)
- 위치: `~/B820PJT` (GitHub 공개 저장소 클론 — 서버에 토큰 저장 안 함), compose 프로젝트 `b820-selfhost`
- https: `caddy` 컨테이너가 DuckDNS DNS 방식으로 인증서 자동 발급·갱신(80/443 불필요). `.env`의 `COMPOSE_PROFILES=https`로 같이 뜬다
- 비밀값: `selfhost/.env`(setup-env.sh가 서버에서 생성), `selfhost/app.env`(PC에서 scp) — 둘 다 저장소 제외
- 크론·백업: `selfhost/crontab.txt`(기존 crontab 맨 뒤에 합침), 백업 `~/b820-backup/날짜/`(14일), 기록 `~/b820-cron.log`(2000줄)
- 업데이트: **자동** — main에 push하면 2분 안에 autodeploy.sh(crontab)가 받아서 web 재빌드, 기록 ~/b820-cron.log. compose·Caddy 변경은 수동 `docker compose up -d --build`
- ⚠️ 회사 공용 서버: `docker compose down -v`·prune·남의 컨테이너 조작·전역 git 설정·crontab 덮어쓰기 금지

## 전환 순서 (1회)
1. `git clone -b selfhost https://github.com/atecwarehouse-svg/B820PJT.git ~/B820PJT && cd ~/B820PJT/selfhost`
2. `bash setup-env.sh atec-pjtphoto.duckdns.org 5000` (DuckDNS 토큰 입력) · PC에서 `app.env`를 scp로 `B820PJT/selfhost/`에 복사(접속 정보는 사내 문서)
3. `docker compose up -d --build` → 빈 DB로 화면·https·PDF 확인(사용자 영향 없음)
4. **저장 중지 공지 뒤** `bash migrate.sh` — 덤프·복원·스키마 노출·행 수 비교. `검증 통과` 아니면 중단
5. 양식 엑셀: Supabase templates 버킷 → `data/templates/` (PC에서 받아 scp)
6. 화면·엑셀 비교 → 드라이브 사진 열기·팀즈는 테스트 방으로만 확인
7. Vercel: `vercel.json`에 리다이렉트 + **crons 삭제**를 main에 같이 올림(이 브랜치 병합)
8. `bash migrate.sh --check` 로 덤프~리다이렉트 사이 늦은 저장 확인
9. crontab 합치기(crontab.txt 맨 위 주석), `bash backup.sh` 첫 백업

**처음부터 다시(복원 실패 시):** `docker compose stop web rest && docker compose exec db psql -U postgres -c "drop schema public cascade; create schema public;"` 후 프로젝트 스키마도 drop → 4번부터.
**되돌리기(당일만):** Vercel 대시보드 › Deployments › 리다이렉트 전 배포 › Instant Rollback. 서버에 새로 저장된 건 Supabase에 없으므로 서버 첫 실사용 저장 전까지만 깔끔.
