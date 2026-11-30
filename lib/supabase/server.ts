import { createClient } from "@supabase/supabase-js";
import { currentSlug, schemaOf } from "@/lib/project";
import { localStorageApi } from "@/lib/supabase/local-storage";

// 서버 전용 클라이언트 — service_role 키 사용 (RLS 우회, 전체 권한).
// 절대 클라이언트 번들에 import 하지 마세요. API route / 스크립트 전용.
//
// 멀티 프로젝트: 프로젝트마다 Postgres 스키마가 다르다(B820=public, 그 외=slug).
//   - 인자 없이 부르면 현재 요청의 프로젝트(x-project 헤더, 없으면 B820) 스키마를 쓴다.
//   - 요청 스코프 밖(unstable_cache 콜백·응답 후 백그라운드·크론)에서는 반드시 slug를 넘길 것
//     (안 넘기면 currentSlug()가 throw — 다른 프로젝트 데이터가 섞이는 것보다 낫다).
//   - 레지스트리(public.projects)·RPC는 createServiceClient(DEFAULT_SLUG)로.
//
// 자체 서버(회사 서버) 운영: 아래 env가 있으면 Supabase 대신
//   POSTGREST_URL   → 같은 도커망의 PostgREST(Supabase가 내부에서 쓰는 것과 같은 프로그램)로 요청을 돌리고
//   LOCAL_FILES_DIR → 양식 엑셀(templates 버킷)을 서버 디스크에 둔다.
// 없으면(Vercel) 지금과 똑같이 Supabase를 쓴다.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const postgrestUrl = process.env.POSTGREST_URL?.replace(/\/$/, "");
const localFilesDir = process.env.LOCAL_FILES_DIR;

export function createServiceClient(slug?: string) {
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Supabase 환경변수 누락: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY",
    );
  }
  const schema = schemaOf(slug ?? currentSlug());
  const client = createClient<any, string, any>(supabaseUrl, serviceRoleKey, {
    db: { schema },
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      // Next.js fetch 캐시 우회 — 항상 최신 데이터 조회 (캐시된 빈 결과 방지)
      fetch: (url, options = {}) => {
        const target = postgrestUrl
          ? String(url).replace(`${supabaseUrl.replace(/\/$/, "")}/rest/v1`, postgrestUrl)
          : url;
        return fetch(target, { ...options, cache: "no-store" });
      },
    },
  });
  if (localFilesDir) {
    // storage는 프로토타입 getter라 대입이 안 된다 — 인스턴스에 덮어씌운다
    Object.defineProperty(client, "storage", { value: localStorageApi(localFilesDir) });
  }
  return client;
}
