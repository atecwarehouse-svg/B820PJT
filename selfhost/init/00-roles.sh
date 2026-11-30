#!/bin/sh
# Supabase에 원래 있던 롤 — 덤프의 GRANT와 PostgREST가 이 이름을 쓴다.
set -e
psql -v ON_ERROR_STOP=1 -U postgres <<SQL
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role supabase_admin nologin;
create role authenticator login noinherit password '${AUTHENTICATOR_PASSWORD}';
grant anon, authenticated, service_role to authenticator;
create schema graphql_public; -- drop_project_schema 가 기본 목록으로 되돌릴 때 쓰는 이름
SQL
