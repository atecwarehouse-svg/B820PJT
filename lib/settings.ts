import { parsePledgeTemplate, type PledgeTemplate } from "@/lib/pledge-template";
// 앱 설정(키/값) 읽기·쓰기 — app_settings 테이블 (migration_settings.sql).
// 관리자 페이지에서 수정하는 값(완료리포트 수신자 등)을 저장한다.

import { createServiceClient } from "@/lib/supabase/server";
import { currentSlug, isDefault } from "@/lib/project";
import { FEATURES_KEY, resolveCustom, type ProjectCustom } from "@/lib/features";
import { parseSlotConfig, type SlotConfig } from "@/lib/slots";
import { parseConsultConfig, type ConsultField } from "@/lib/consultation-form";

export const REPORT_MAIL_KEY = "report_mail_to";
export const INSTALL_TEAMS_KEY = "install_teams"; // 설치팀 목록 (JSON [{team,name,phone}], 구버전 문자열 배열 호환)
export const INSPECT_CHECKLIST_KEY = "inspect_checklist"; // 배차표 검수항목 (JSON {vehicle,device})
export const SHARED_PASSWORD_KEY = "shared_password"; // 협력업체 공용 비밀번호(진행현황 엑셀 다운로드·대시보드 상세 잠금) — 비면 env/기본값
export const PROJECT_PERIOD_KEY = "project_period"; // 프로젝트 시작일~종료일 "YYYY-MM-DD~YYYY-MM-DD" — 빈 양식 전개일정 3행 날짜용
// 수량 차감 방식(공항버스형) — "1"이면 차량 예정일을 작업 시작·완료에 맞춰 자동 재배정(lib/quota.ts)
export const QUOTA_MODE_KEY = "quota_mode";
export async function isQuotaMode(slug?: string): Promise<boolean> {
  return (await getSetting(QUOTA_MODE_KEY, slug)) === "1";
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** "YYYY-MM-DD~YYYY-MM-DD" 또는 {start,end} → 검증된 {start,end}, 아니면 null */
export function parsePeriod(v: unknown): { start: string; end: string } | null {
  const o = typeof v === "string" ? (([s, e]) => ({ start: s, end: e }))(v.split("~")) : (v as { start?: unknown; end?: unknown } | null);
  const start = String(o?.start ?? "").trim();
  const end = String(o?.end ?? "").trim();
  if (!YMD.test(start) || !YMD.test(end) || end < start) return null;
  return { start, end };
}

// 업무일별 설치시작 보고 현황 — JSON {운수사: [담당 검수자…]}.
// 두 가지를 겸한다: (1) 보고 완료 운수사 잠금(키 존재 여부), (2) 그날 담당 검수자 배정
// (설치시작·완료 팀즈 카드를 담당자 개인방으로 보내는 라우팅 기준).
export const startReportKey = (date: string) => `start_report_sent:${date}`;

// 저장값 → {운수사: [검수자…]}.
// 구버전 값 호환 필수: 담당자 도입 전에는 운수사 문자열 배열(["삼환교통", …])로 저장했다.
// 이걸 잘못 읽으면 그날의 보고 완료 잠금이 통째로 풀린다.
//
// 반환값은 프로토타입 없는 객체다. 운수사명을 키로 쓰기 때문에 일반 객체면
// "toString"·"constructor" 같은 이름이 실제로 없는데도 있는 것처럼 조회된다
// (`"toString" in map` → true, `map["constructor"]` → 함수). 그러면 담당자 조회가
// 함수를 반환해 카드 발송이 깨지고, 보고 여부 판정도 잘못된다.
export function parseStartReport(raw: string | null): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "{}");
  } catch {
    return out;
  }
  if (Array.isArray(v)) {
    for (const op of v) if (typeof op === "string") out[op] = [];
    return out;
  }
  if (!v || typeof v !== "object") return out;
  for (const [op, names] of Object.entries(v as Record<string, unknown>)) {
    out[op] = Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [];
  }
  return out;
}

/** 화면 표시용 읽기 — 조회 실패는 '기록 없음'으로 처리(잠금이 잠깐 안 보일 뿐). */
export async function getStartReport(date: string, slug?: string): Promise<Record<string, string[]>> {
  return parseStartReport(await getSetting(startReportKey(date), slug));
}

/** 수정 전 읽기 — 조회 실패 시 던진다.
 *  getSetting은 오류를 삼키고 null을 주기 때문에, 그대로 쓰면 일시적 DB 오류를
 *  '아직 아무도 보고 안 함'으로 오해해 그날 기록 전체를 덮어써 버린다. */
export async function getStartReportForUpdate(date: string, slug?: string): Promise<Record<string, string[]>> {
  return getAssignMapForUpdate(startReportKey(date), slug);
}

// 수정 전 읽기 — getSetting과 달리 조회 실패 시 던진다(오류를 '값 없음'으로 오해해 덮어쓰지 않게)
async function getSettingForUpdate(key: string, slug?: string): Promise<string | null> {
  const supabase = createServiceClient(slug);
  const { data, error } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`보고 기록을 읽지 못했습니다: ${error.message}`);
  return typeof data?.value === "string" ? data.value : null;
}
async function getAssignMapForUpdate(key: string, slug?: string): Promise<Record<string, string[]>> {
  return parseStartReport(await getSettingForUpdate(key, slug));
}

// 업무일별 설치시작 보고 내용 — {운수사: {note, startTime}} 마지막으로 보낸 특이사항·시작시간.
// '수정·재보고' 때 입력칸을 다시 채우는 용도(보고 잠금은 start_report_sent가 따로 관리).
export const startReportMetaKey = (date: string) => `start_report_meta:${date}`;
export type StartReportMeta = Record<string, { note: string; startTime: string }>;
export function parseStartReportMeta(raw: string | null): StartReportMeta {
  const out: StartReportMeta = Object.create(null); // 운수사명이 키 — parseStartReport와 같은 이유로 프로토타입 없음
  try {
    const v: unknown = JSON.parse(raw ?? "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [op, x] of Object.entries(v)) {
        if (!x || typeof x !== "object") continue;
        const o = x as { note?: unknown; startTime?: unknown };
        out[op] = { note: String(o.note ?? ""), startTime: String(o.startTime ?? "") };
      }
    }
  } catch {
    // 깨진 값 — 빈 값으로(재보고 칸만 비어 보인다)
  }
  return out;
}
/** 수정 전 읽기 — 조회 실패 시 던진다(다른 운수사 기록을 빈 값으로 덮어쓰지 않게). */
export async function getStartReportMetaForUpdate(date: string, slug?: string): Promise<StartReportMeta> {
  return parseStartReportMeta(await getSettingForUpdate(startReportMetaKey(date), slug));
}

// 업무일별 설치팀 → 담당 검수자 — JSON {"1팀 홍길동": ["김준영"], …}. 설치시작 보고 화면에서 팀별로 지정(즉시 저장).
// 설치시작·완료 카드는 그 차량 기록의 설치팀(records.team, 정규화 라벨)으로 이 표를 찾아 검수자 개인방에 보낸다.
// 카드에는 표시하지 않는다(라우팅 전용). 운수사별 배정(start_report_sent)은 팀 배정이 없을 때의 폴백.
export const teamInspectorsKey = (date: string) => `team_inspectors:${date}`;
export async function getTeamInspectors(date: string, slug?: string): Promise<Record<string, string[]>> {
  return parseStartReport(await getSetting(teamInspectorsKey(date), slug));
}
export async function getTeamInspectorsForUpdate(date: string, slug?: string): Promise<Record<string, string[]>> {
  return getAssignMapForUpdate(teamInspectorsKey(date), slug);
}

// 설치팀 소속사 선택지 — 관리자 '소속' 탭에서 추가·이름 변경·삭제(app_settings.team_companies, JSON string[]).
// 저장값이 없으면 B820은 기존 두 회사, 다른 프로젝트는 빈 목록(팀에 적힌 소속은 항상 목록에 합쳐진다).
export const TEAM_COMPANIES_KEY = "team_companies";
export const DEFAULT_TEAM_COMPANIES = ["아림기술", "모리온"];

export async function getTeamCompanies(slug?: string): Promise<string[]> {
  const raw = await getSetting(TEAM_COMPANIES_KEY, slug);
  let list: string[] = raw === null && isDefault(slug ?? currentSlug()) ? [...DEFAULT_TEAM_COMPANIES] : [];
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) list = arr.map((v) => String(v).trim()).filter(Boolean);
    } catch {
      /* 깨진 값 → 빈 목록 */
    }
  }
  for (const t of await getInstallTeamsFull(slug)) if (t.company && !list.includes(t.company)) list.push(t.company);
  return list;
}

export interface InstallTeam {
  team: string; // 팀명 (예: 1팀)
  name: string; // 이름
  phone: string; // 전화번호 (설치팀 호출 버튼에서만 사용, 카드·드롭다운 미노출)
  company: string; // 소속사 (소속사 목록 중 하나 또는 "" = 미지정)
}

// 팀 표시 라벨 = "팀명 이름" — 기록 페이지 드롭다운·팀즈 카드에 쓰이는 문자열
export function teamLabel(t: InstallTeam): string {
  return [t.team, t.name].filter(Boolean).join(" ");
}

// 기록의 팀 표기 통합 — 구기록("부천1")·신기록("부천1 최봉식")을 현재 등록된 팀의
// 라벨("팀명 이름")로 정규화해 같은 팀으로 집계. 등록에 없는 표기는 그대로 둔다.
export function makeTeamNormalizer(installTeams: InstallTeam[]) {
  return (raw: string | null): string => {
    const s = (raw ?? "").trim();
    if (!s) return "팀 미입력";
    for (const t of installTeams) {
      if (s === t.team || s === teamLabel(t) || s.startsWith(t.team + " ")) return teamLabel(t);
    }
    return s;
  };
}

// 설치팀 전체(팀명·이름·전화) 읽기 — 미설정/테이블 미생성이면 빈 배열.
// 구버전 문자열 배열(["1팀"])은 {team:"1팀", name:"", phone:""}로 변환.
export async function getInstallTeamsFull(slug?: string): Promise<InstallTeam[]> {
  const raw = await getSetting(INSTALL_TEAMS_KEY, slug);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((v) =>
        typeof v === "string"
          ? { team: v.trim(), name: "", phone: "", company: "" }
          : {
              team: String(v?.team ?? "").trim(),
              name: String(v?.name ?? "").trim(),
              phone: String(v?.phone ?? "").trim(),
              company: String(v?.company ?? "").trim(),
            },
      )
      .filter((v) => v.team);
  } catch {
    return [];
  }
}

// 설치팀 드롭다운 선택지("팀명 이름") — 기록 페이지용 (비면 자유입력으로 폴백)
export async function getInstallTeams(): Promise<string[]> {
  return (await getInstallTeamsFull()).map(teamLabel);
}

// 프로젝트별 기능 켜기/끄기 + 맞춤 값(lib/features.ts) — 저장값 없으면 종류별 기본값
export async function getCustom(slug?: string): Promise<ProjectCustom> {
  const s = slug ?? currentSlug();
  return resolveCustom(s, await getSetting(FEATURES_KEY, s));
}

// 값 읽기. 행 없음/테이블 미생성 등 오류 시 null → 호출측에서 env 폴백.
export async function getSetting(key: string, slug?: string): Promise<string | null> {
  try {
    const supabase = createServiceClient(slug);
    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", key)
      .maybeSingle();
    if (error || !data) return null;
    return typeof data.value === "string" ? data.value : null;
  } catch {
    return null;
  }
}

export async function setSetting(key: string, value: string, slug?: string): Promise<void> {
  const supabase = createServiceClient(slug);
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) {
    // 테이블 미생성이면 마이그레이션 안내를 붙여 사용자에게 보여줌
    const hint = /app_settings/.test(error.message)
      ? " — supabase/migration_settings.sql 을 Supabase SQL Editor에서 실행하세요."
      : "";
    throw new Error(error.message + hint);
  }
}

// ── 사진 양식(칸 구성) — 프로젝트별. 없으면 B820 기본값(lib/slots.ts) ──
export const PHOTO_SLOTS_KEY = "photo_slots";

// ── 안전관리 서약서 양식 — 프로젝트별. 없으면 기준양식(버스단말기설치 양식, lib/pledge-template.ts) ──
export const PLEDGE_TEMPLATE_KEY = "safety_pledge";
export async function getPledgeTemplate(slug?: string): Promise<PledgeTemplate> {
  return parsePledgeTemplate(await getSetting(PLEDGE_TEMPLATE_KEY, slug));
}
export async function getSlotConfig(slug?: string): Promise<SlotConfig> {
  return parseSlotConfig(await getSetting(PHOTO_SLOTS_KEY, slug));
}

// ── 운수사 협의사항 폼 양식(항목명·선택지·사용 여부) — 프로젝트별. 없으면 B820 기본(lib/consultation-form.ts) ──
export const CONSULT_FORM_KEY = "consult_form";
// 검수자(이름 → 팀즈 개인방 웹훅) JSON — 관리자 '검수자' 탭. 없으면 환경변수 TEAMS_INSPECTOR_WEBHOOKS(기존 4명). 파서는 lib/teams.ts
export const INSPECTORS_KEY = "inspectors";
// 프로젝트 전용 팀즈 방 웹훅 — 있으면 모든 카드가 여기로만, 빈 값이면 발송 안 함(데모). 없으면 환경변수 방. 해석은 lib/teams.ts roomOverride
export const TEAMS_ROOM_KEY = "teams_room";
export async function getConsultConfig(slug?: string): Promise<ConsultField[]> {
  return parseConsultConfig(await getSetting(CONSULT_FORM_KEY, slug));
}
