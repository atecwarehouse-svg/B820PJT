// 대시보드 통계 로더 — 전체 차량 대비 완료(기본 13장) 현황.
// 메타데이터는 Supabase. Supabase REST는 요청당 1000행 제한이 있어 페이지네이션으로 전수 조회.

import { createServiceClient } from "@/lib/supabase/server";
import { fetchAll, chunk } from "@/lib/supabase/paginate";
import { workDateString } from "@/lib/work-day";
import { BEFORE_SLOTS, AFTER_SLOTS, isDefaultSlotConfig, photoCount, stdSlotKeys } from "@/lib/slots";
import { getSlotConfig, isQuotaMode } from "@/lib/settings";
import { getPlanDays, getPlanOps } from "@/lib/quota";
import { loadOperatorAddresses } from "@/lib/operator-address";
import { MODEM_FAULT_KIND } from "@/lib/modem";

export interface OperatorProgress {
  operator: string;
  total: number; // 해당 운수사 전체 차량 수
  complete: number; // 13장 이상
  inProgress: number; // 1~12장
}

export interface DashboardStats {
  target: number; // 기준 장수 (13)
  totalVehicles: number;
  complete: number;
  inProgress: number;
  notStarted: number;
  byOperator: OperatorProgress[];
}

type SB = ReturnType<typeof createServiceClient>;

function assemble(target: number, ops: OperatorProgress[]): DashboardStats {
  let totalVehicles = 0;
  let complete = 0;
  let inProgress = 0;
  for (const o of ops) {
    totalVehicles += o.total;
    complete += o.complete;
    inProgress += o.inProgress;
  }
  // 시작된(완료/진행중 ≥1) 운수사만, 남은 작업(미완료) 많은 순으로
  const byOperator = ops
    .filter((o) => o.complete + o.inProgress > 0)
    .sort((a, b) => b.total - b.complete - (a.total - a.complete));
  return {
    target,
    totalVehicles,
    complete,
    inProgress,
    notStarted: totalVehicles - complete - inProgress,
    byOperator,
  };
}

// DB 집계 뷰(operator_progress) 사용 — 수만 행을 앱으로 안 가져옴. 뷰 없으면 null.
async function loadFromView(supabase: SB, target: number): Promise<DashboardStats | null> {
  const { data, error } = await supabase
    .from("operator_progress")
    .select("operator, total, complete, in_progress")
    .range(0, 9999); // 운수사 수만큼(수십~수백) — 제한 여유
  if (error || !data) return null; // 뷰 미생성(마이그레이션 전) → 폴백
  const ops: OperatorProgress[] = data.map((r) => ({
    operator: (r.operator as string)?.trim() || "미지정",
    total: r.total as number,
    complete: r.complete as number,
    inProgress: r.in_progress as number,
  }));
  return assemble(target, ops);
}

// 표준 슬롯(설치전 7 + 설치후 7) 키 — 완료 판정은 이 14칸만 센다.
// photos 테이블에는 사용자가 추가한 커스텀 칸(before_custom_*)도 함께 저장되므로
// 필터 없이 세면 표준 칸이 비어도 완료로 잘못 집계된다.
const STD_SLOT_KEYS = [...BEFORE_SLOTS, ...AFTER_SLOTS].map((s) => s.slotKey);
const STD_SLOT_SET = new Set(STD_SLOT_KEYS);

// '단말기 없음'(na_slots)도 표준 14칸만 센다 — '증차차량' 체크는 설치전 칸 전체를
// na_slots에 넣는데 커스텀 칸(before_custom_*)까지 들어가, 길이를 그대로 세면
// 표준 칸이 덜 찬 차량이 완료로 집계된다. (뷰도 migration_progress_std_na.sql로 동일 처리)
function stdNaCount(na: unknown, set: Set<string> = STD_SLOT_SET): number {
  return Array.isArray(na) ? na.filter((k) => set.has(k as string)).length : 0;
}

// 폴백: 차량/사진 전수 조회 후 앱에서 집계 (뷰가 아직 없을 때).
// '단말기 없음'(records.na_slots) 칸은 사진 1장으로 간주해 합산.
async function loadByScan(supabase: SB, target: number, keys: string[] = STD_SLOT_KEYS): Promise<DashboardStats> {
  const keySet = new Set(keys);
  const [vehicles, photoRows, naRows] = await Promise.all([
    fetchAll<{ plate: string; operator: string | null }>((from, to) =>
      supabase.from("vehicles").select("plate, operator").order("plate").range(from, to),
    ),
    fetchAll<{ plate: string }>((from, to) =>
      supabase
        .from("photos")
        .select("plate")
        .in("slot_key", keys)
        .order("id")
        .range(from, to),
    ),
    fetchAll<{ plate: string; na_slots: string[] | null }>((from, to) =>
      supabase.from("records").select("plate, na_slots").order("plate").range(from, to),
    ),
  ]);

  const photoCount = new Map<string, number>();
  for (const p of photoRows) {
    photoCount.set(p.plate, (photoCount.get(p.plate) ?? 0) + 1);
  }
  const naCount = new Map<string, number>();
  for (const r of naRows) {
    naCount.set(r.plate, stdNaCount(r.na_slots, keySet));
  }

  const byOp = new Map<string, OperatorProgress>();
  for (const v of vehicles) {
    const c = (photoCount.get(v.plate) ?? 0) + (naCount.get(v.plate) ?? 0);
    const op = v.operator?.trim() || "미지정";
    const rec = byOp.get(op) ?? { operator: op, total: 0, complete: 0, inProgress: 0 };
    rec.total++;
    if (c >= target) rec.complete++;
    else if (c > 0) rec.inProgress++;
    byOp.set(op, rec);
  }
  return assemble(target, [...byOp.values()]);
}

export async function loadStats(slug: string): Promise<DashboardStats> {
  const supabase = createServiceClient(slug);
  const cfg = await getSlotConfig(slug); // 프로젝트별 사진 양식
  const target = photoCount(cfg);
  const keys = stdSlotKeys(cfg);
  const keySet = new Set(keys);
  // 집계 뷰 우선, 없으면 전수 스캔으로 폴백
  // 집계 뷰는 B820 표준 14칸을 하드코딩했으므로 양식이 기본일 때만 쓴다
  return (isDefaultSlotConfig(cfg) ? await loadFromView(supabase, target) : null) ?? (await loadByScan(supabase, target, keys));
}

// 진행중 = 사진을 1장 이상 올렸고 아직 13장 미만인 차량.
// (사진 0장은 진행중 아님 → 미설치로 집계. 삭제된 차량도 자연히 미설치가 됨)
export interface InProgressVehicle {
  plate: string;
  operator: string;
  route: string;
  team: string; // 설치팀 표기 "팀명 이름" (records.team)
  photoCount: number;
}

export async function loadInProgressList(slug: string): Promise<InProgressVehicle[]> {
  const supabase = createServiceClient(slug);
  const cfg = await getSlotConfig(slug); // 프로젝트별 사진 양식
  const target = photoCount(cfg);
  const keys = stdSlotKeys(cfg);
  const keySet = new Set(keys);

  // 시작된 차량 = records 존재. + plate별 사진 장수. '단말기 없음'은 사진 1장으로 간주.
  const [recRows, photoRows] = await Promise.all([
    fetchAll<{ plate: string; na_slots: string[] | null; team: string | null }>((from, to) =>
      supabase.from("records").select("plate, na_slots, team").order("plate").range(from, to),
    ),
    fetchAll<{ plate: string }>((from, to) =>
      supabase
        .from("photos")
        .select("plate")
        .in("slot_key", keys)
        .order("id")
        .range(from, to),
    ),
  ]);
  const photoCnt = new Map<string, number>();
  for (const p of photoRows) photoCnt.set(p.plate, (photoCnt.get(p.plate) ?? 0) + 1);
  // 충족 칸수 = 사진수 + 단말기없음 칸수
  const count = new Map<string, number>();
  const teamOf = new Map<string, string>();
  for (const r of recRows) {
    count.set(r.plate, (photoCnt.get(r.plate) ?? 0) + stdNaCount(r.na_slots, keySet));
    teamOf.set(r.plate, (r.team ?? "").trim());
  }

  // 충족 1칸 이상 & 13칸 미만 = 진행중 (0칸은 제외 → 미설치로 집계)
  const candidates = recRows
    .map((r) => r.plate)
    .filter((plate) => {
      const c = count.get(plate) ?? 0;
      return c >= 1 && c < target;
    });
  if (candidates.length === 0) return [];

  // 후보 차량의 운수사/노선 조회 (100대씩 — in() URL 길이 상한)
  const meta = new Map<string, { operator: string; route: string }>();
  for (const part of chunk(candidates)) {
    const { data, error } = await supabase
      .from("vehicles")
      .select("plate, operator, route")
      .in("plate", part);
    if (error) throw new Error(error.message);
    for (const v of data ?? []) {
      meta.set(v.plate, { operator: v.operator ?? "", route: v.route ?? "" });
    }
  }

  return candidates
    .map((plate) => ({
      plate,
      operator: meta.get(plate)?.operator ?? "",
      route: meta.get(plate)?.route ?? "",
      team: teamOf.get(plate) ?? "",
      photoCount: count.get(plate) ?? 0,
    }))
    .sort((a, b) => b.photoCount - a.photoCount); // 완료 임박 순
}

// ============================================================
// 설치 진행현황 (완료 = 저장 + 설치 전·후 사진 완료) · 설치 일정
// 완료 = records.saved_at 있음 + 설치전 7·설치후 7 표준 슬롯 전부 충족(사진 또는 '단말기 없음').
// 완료일 = saved_at(업무일 기준).
// ============================================================

// 완료된 plate → saved_at(ISO) 맵.
// 설치 시작 단계(설치전 사진만 올리고 저장 — 설치시작 카드 발송용)에서도 saved_at이
// 찍히므로, 저장 여부만으로 완료로 집계하면 안 된다. 설치후 사진까지 모두 충족해야 완료.
export async function fetchCompletedMap(supabase: SB, keys: string[] = STD_SLOT_KEYS): Promise<Map<string, string>> {
  const stdSlots = keys;
  const [recs, photoRows] = await Promise.all([
    fetchAll<{ plate: string; saved_at: string; na_slots: string[] | null }>((from, to) =>
      supabase
        .from("records")
        .select("plate, saved_at, na_slots")
        .not("saved_at", "is", null)
        .order("plate")
        .range(from, to),
    ),
    fetchAll<{ plate: string; slot_key: string }>((from, to) =>
      supabase
        .from("photos")
        .select("plate, slot_key")
        .in("slot_key", stdSlots)
        .order("id")
        .range(from, to),
    ),
  ]);

  const bySlot = new Map<string, Set<string>>();
  for (const p of photoRows) {
    const s = bySlot.get(p.plate) ?? new Set<string>();
    s.add(p.slot_key);
    bySlot.set(p.plate, s);
  }

  const map = new Map<string, string>();
  for (const r of recs) {
    if (!r.plate || !r.saved_at) continue;
    const have = bySlot.get(r.plate);
    const na = new Set<string>(Array.isArray(r.na_slots) ? r.na_slots : []);
    if (stdSlots.every((k) => have?.has(k) || na.has(k))) map.set(r.plate, r.saved_at);
  }
  return map;
}

export interface InstallGroup {
  operator: string;
  route: string;
  total: number;
  complete: number; // saved_at 있음
  todayComplete: number; // saved_at 날짜 == 오늘(KST)
}

export interface CompletedVehicle {
  plate: string;
  operator: string;
  route: string;
  workDate: string; // 완료 업무일 (YYYY-MM-DD, 20:00~익일 12:00 기준)
}

export interface InstallProgress {
  totalVehicles: number;
  complete: number;
  notComplete: number;
  todayComplete: number;
  today: string; // 현재 업무일
  groups: InstallGroup[];
  completedList: CompletedVehicle[]; // 날짜별 검색용 (완료 차량만)
}

/** 그 업무일(workDay 12:00 KST~)에 설치를 시작(시작 카드)하거나 저장한 차량이 하나라도 있는지 — 크론 '설치 없는 날' 판정 */
export async function hadWorkActivity(slug: string, workDay: string): Promise<boolean> {
  const from = new Date(`${workDay}T12:00:00+09:00`);
  const a = from.toISOString();
  const b = new Date(from.getTime() + 86400000).toISOString();
  const { count, error } = await createServiceClient(slug)
    .from("records")
    .select("plate", { count: "exact", head: true })
    .or(`and(start_notified_at.gte.${a},start_notified_at.lt.${b}),and(saved_at.gte.${a},saved_at.lt.${b})`);
  if (error) throw new Error(error.message);
  return (count ?? 0) > 0;
}

export async function loadInstallProgress(slug: string): Promise<InstallProgress> {
  const supabase = createServiceClient(slug);
  const [vehicles, completed] = await Promise.all([
    fetchAll<{ plate: string; operator: string | null; route: string | null }>((from, to) =>
      supabase.from("vehicles").select("plate, operator, route").order("plate").range(from, to),
    ),
    fetchCompletedMap(supabase, stdSlotKeys(await getSlotConfig(slug))),
  ]);

  const today = workDateString(new Date()); // 현재 업무일(20:00~익일 12:00 기준)
  let complete = 0;
  let todayComplete = 0;
  const byGroup = new Map<string, InstallGroup>();
  const completedList: CompletedVehicle[] = [];

  for (const v of vehicles) {
    const op = v.operator?.trim() || "미지정";
    const rt = v.route?.trim() || "";
    const key = `${op}|||${rt}`;
    const g =
      byGroup.get(key) ?? { operator: op, route: rt, total: 0, complete: 0, todayComplete: 0 };
    g.total++;
    const savedAt = completed.get(v.plate);
    if (savedAt) {
      complete++;
      g.complete++;
      const wd = workDateString(savedAt);
      completedList.push({ plate: v.plate, operator: op, route: rt, workDate: wd });
      if (wd === today) {
        todayComplete++;
        g.todayComplete++;
      }
    }
    byGroup.set(key, g);
  }

  // 작업 시작된(완료 ≥1) 영업소만, 미완료 많은 순
  const groups = [...byGroup.values()]
    .filter((g) => g.complete > 0)
    .sort((a, b) => b.total - b.complete - (a.total - a.complete));

  // 완료 차량은 업무일 최신순으로
  completedList.sort((a, b) => b.workDate.localeCompare(a.workDate));

  return {
    totalVehicles: vehicles.length,
    complete,
    notComplete: vehicles.length - complete,
    todayComplete,
    today,
    groups,
    completedList,
  };
}

// 특정 업무일에 설치 예정인 차량을 운수사·노선별로 집계 — 설치시작 보고 카드용.
export interface TodayPlanGroup {
  operator: string;
  route: string;
  planned: number;
}

// byOperator: 수량 차감 방식 프로젝트 — 노선별 대수는 임의 배정된 명목값이라 운수사 단위로만(route "")
export async function loadTodayPlanGroups(slug: string, date: string, byOperator = false): Promise<TodayPlanGroup[]> {
  // 수량 차감 방식은 올린 엑셀의 운수사별 계획(plan_ops) — 예정일 대수는 앞당겨 설치한 만큼 줄어 있다
  const planned = byOperator ? (await getPlanOps(slug))?.[date] : undefined;
  if (planned)
    return Object.entries(planned)
      .map(([operator, n]) => ({ operator, route: "", planned: n }))
      .sort((a, b) => b.planned - a.planned || a.operator.localeCompare(b.operator, "ko"));
  const supabase = createServiceClient(slug);
  const vehicles = await fetchAll<{
    planned_date: string | null;
    operator: string | null;
    route: string | null;
  }>((from, to) =>
    supabase.from("vehicles").select("planned_date, operator, route").order("plate").range(from, to),
  );

  const byGroup = new Map<string, TodayPlanGroup>();
  for (const v of vehicles) {
    if (!v.planned_date || v.planned_date.slice(0, 10) !== date) continue;
    const op = v.operator?.trim() || "미지정";
    const rt = byOperator ? "" : v.route?.trim() || "";
    const key = `${op}|||${rt}`;
    const g = byGroup.get(key) ?? { operator: op, route: rt, planned: 0 };
    g.planned++;
    byGroup.set(key, g);
  }
  return [...byGroup.values()].sort(
    (a, b) => b.planned - a.planned || a.operator.localeCompare(b.operator, "ko"),
  );
}

// 배차표에서 '설치제외' 체크된 금일 차량 목록 — 대시보드 금일 설치현황 타일용.
// dispatch_times는 배차표 저장 시에만 행이 생김. excluded 컬럼 없는 DB(마이그레이션 전)나
// 조회 실패 시 빈 목록(타일 차감만 생략, 대시보드는 정상 동작).
// 일정 재업로드로 예정일이 바뀌었거나 삭제된 차량의 옛 배차표 행이 남아 있어도
// 차감되지 않도록, 그날 예정(planned_date=date)인 차량과 교집합만 돌려준다.
export async function loadTodayExcludedPlates(slug: string, date: string): Promise<string[]> {
  return (await loadTodayExcluded(slug, date)).map((e) => e.plate);
}

// 위와 같은 목록에 제외 사유(금일완료 리포트에서 입력)를 붙여서. 사유 컬럼이 없는
// DB(migration_exclude_reason.sql 미실행)면 사유는 빈 문자열.
export async function loadTodayExcluded(
  slug: string,
  date: string,
): Promise<{ plate: string; reason: string }[]> {
  const supabase = createServiceClient(slug);
  const query = (cols: string) =>
    supabase
      .from("dispatch_times")
      .select(cols)
      .eq("date", date)
      .eq("excluded", true)
      .order("plate")
      .range(0, 999);
  type Row = { plate: string; exclude_reason?: string | null };
  type Res = { data: Row[] | null; error: { message: string } | null };
  let res = (await query("plate, exclude_reason")) as unknown as Res;
  if (res.error && /exclude_reason/i.test(res.error.message)) {
    res = (await query("plate")) as unknown as Res;
  }
  const { data, error } = res;
  if (error || !data?.length) return [];
  const reasons = new Map(data.map((r) => [r.plate, (r.exclude_reason ?? "").trim()]));
  const plates = data.map((r) => r.plate).filter(Boolean);
  // 100대씩 나눠 조회 — 한 번에 보내면 URL 길이 초과로 실패하고,
  // 앞부분만 자르면 그 뒤 제외 차량이 조용히 빠진다.
  const planned = new Set<string>();
  for (const part of chunk(plates)) {
    const { data: veh, error: vehError } = await supabase
      .from("vehicles")
      .select("plate")
      .eq("planned_date", date)
      .in("plate", part);
    if (vehError) return [];
    for (const v of veh ?? []) planned.add(v.plate);
  }
  return plates
    .filter((p) => planned.has(p))
    .map((plate) => ({ plate, reason: reasons.get(plate) ?? "" }));
}

// 배차표에서 '타코 미연결' 사유가 적힌 금일 차량 — 금일완료 리포트 특이사항 자동 포함용.
// 설치제외와 같은 규칙: 그날 예정(planned_date=date)인 차량과 교집합만 돌려준다
// (일정 재업로드로 예정일이 바뀐 차량의 옛 배차표 행이 리포트에 올라오지 않도록).
export async function loadTodayTachoOff(
  slug: string,
  date: string,
): Promise<{ plate: string; reason: string }[]> {
  const supabase = createServiceClient(slug);
  const { data, error } = await supabase
    .from("dispatch_times")
    .select("plate, tacho_reason")
    .eq("date", date)
    .not("tacho_reason", "is", null)
    .order("plate")
    .range(0, 999);
  if (error || !data?.length) return [];
  const rows = data
    .map((r) => ({ plate: r.plate as string, reason: (r.tacho_reason ?? "").trim() }))
    .filter((r) => r.plate && r.reason);
  if (rows.length === 0) return [];
  const planned = new Set<string>();
  for (const part of chunk(rows.map((r) => r.plate))) {
    const { data: veh, error: vehError } = await supabase
      .from("vehicles")
      .select("plate")
      .eq("planned_date", date)
      .in("plate", part);
    if (vehError) return [];
    for (const v of veh ?? []) planned.add(v.plate);
  }
  return rows.filter((r) => planned.has(r.plate));
}

// 금일 '장애접수' 모뎀 — 교체할 모뎀이 없어 업체(AI텔레콤)에 인계한 차량과 증상.
// 금일완료 리포트 특이사항 블록용. 테이블이 없거나 조회 실패면 빈 목록(기능만 생략).
export async function loadTodayModemFaults(
  slug: string,
  date: string,
): Promise<{ plate: string; reason: string }[]> {
  const supabase = createServiceClient(slug);
  const { data, error } = await supabase
    .from("modem_defects")
    .select("plate, symptom")
    .eq("date", date)
    .eq("kind", MODEM_FAULT_KIND)
    .order("plate")
    .range(0, 999);
  if (error || !data?.length) return [];
  return data
    .map((r) => ({ plate: r.plate as string, reason: (r.symptom ?? "").trim() }))
    .filter((r) => r.plate);
}

export interface ScheduleDayOp {
  operator: string;
  count: number; // 그 날 이 운수사 예정 대수
  done: number; // 그 중 완료
  routes?: { route: string; count: number }[]; // 노선별 대수 (내림차순 — 팝업용)
  models?: { model: string; count: number }[]; // 모델별 대수 (내림차순 — 팝업용)
  address?: string; // 야간 박차지 주소 (템플릿 E열 — 팝업용)
}

export interface ScheduleDay {
  date: string; // YYYY-MM-DD (설치 예정일)
  planned: number; // 그 날 예정 대수
  pilot: number; // 그 중 시범설치 대수
  done: number; // 그 중 완료(저장)된 대수
  ops?: ScheduleDayOp[]; // 운수사별 내역 (대수 내림차순 — 달력 표시·팝업용)
}

export interface ScheduleStats {
  days: ScheduleDay[];
  doneByDate: { date: string; done: number }[]; // 완료 업무일(saved_at 기준)별 실적 대수 — 진척율 탭용, 날짜 오름차순
  cumPlanned: number[]; // days 순서의 누적 계획
  cumDone: number[]; // days 순서의 누적 실적
  // 원본 계획(수량 차감 방식 프로젝트만, 날짜 오름차순) — days의 지난 날짜는 실적으로 덮이므로
  // 리포트 누적 계획·진척율 계획은 이걸 쓴다(lib/quota.ts PLAN_DAYS_KEY). 없으면 days 그대로.
  planDays?: { date: string; planned: number }[];
  totalPlanned: number;
  totalDone: number;
  pilotTotal: number;
  pilotDone: number;
}

export async function loadScheduleStats(slug: string): Promise<ScheduleStats> {
  const supabase = createServiceClient(slug);
  const [vehicles, completed, addresses] = await Promise.all([
    fetchAll<{
      plate: string;
      operator: string | null;
      route: string | null;
      model: string | null;
      planned_date: string | null;
      is_pilot: boolean | null;
    }>((from, to) =>
      supabase
        .from("vehicles")
        .select("plate, operator, route, model, planned_date, is_pilot")
        .order("plate")
        .range(from, to),
    ),
    fetchCompletedMap(supabase, stdSlotKeys(await getSlotConfig(slug))),
    // 주소(템플릿 E열)는 부가 정보 — 실패해도 일정 집계는 그대로 진행
    loadOperatorAddresses(slug).catch(() => ({}) as Record<string, string>),
  ]);

  type OpAcc = ScheduleDayOp & { routeCnt: Map<string, number>; modelCnt: Map<string, number> };
  const byDate = new Map<string, ScheduleDay>();
  const opsByDate = new Map<string, Map<string, OpAcc>>();
  let pilotTotal = 0;
  let pilotDone = 0;

  const doneDates = new Map<string, number>(); // 완료 업무일 → 대수 (계획에 포함된 차량만)

  for (const v of vehicles) {
    if (!v.planned_date) continue; // 예정일 없는 차량은 일정 집계 제외
    const date = v.planned_date.slice(0, 10);
    const d = byDate.get(date) ?? { date, planned: 0, pilot: 0, done: 0 };
    d.planned++;
    const savedAt = completed.get(v.plate);
    const isDone = savedAt !== undefined;
    if (savedAt) {
      const wd = workDateString(savedAt);
      doneDates.set(wd, (doneDates.get(wd) ?? 0) + 1);
    }
    if (v.is_pilot) {
      d.pilot++;
      pilotTotal++;
      if (isDone) pilotDone++;
    }
    if (isDone) d.done++;
    byDate.set(date, d);

    const op = v.operator?.trim() || "미지정";
    const ops = opsByDate.get(date) ?? new Map<string, OpAcc>();
    const o: OpAcc =
      ops.get(op) ?? {
        operator: op,
        count: 0,
        done: 0,
        routeCnt: new Map<string, number>(),
        modelCnt: new Map<string, number>(),
      };
    o.count++;
    if (isDone) o.done++;
    const rt = v.route?.trim() || "미지정";
    o.routeCnt.set(rt, (o.routeCnt.get(rt) ?? 0) + 1);
    const md = v.model?.trim() || "정보없음";
    o.modelCnt.set(md, (o.modelCnt.get(md) ?? 0) + 1);
    ops.set(op, o);
    opsByDate.set(date, ops);
  }

  for (const [date, ops] of opsByDate) {
    const d = byDate.get(date);
    if (d) {
      d.ops = [...ops.values()]
        .map((o) => {
          const { routeCnt, modelCnt, ...rest } = o;
          return {
            ...rest,
            routes: [...routeCnt.entries()]
              .map(([route, count]) => ({ route, count }))
              .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route, "ko")),
            models: [...modelCnt.entries()]
              .map(([model, count]) => ({ model, count }))
              .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model, "ko")),
            address: addresses[o.operator] || undefined,
          };
        })
        .sort((a, b) => b.count - a.count || a.operator.localeCompare(b.operator, "ko"));
    }
  }

  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const cumPlanned: number[] = [];
  const cumDone: number[] = [];
  let cp = 0;
  let cd = 0;
  for (const d of days) {
    cp += d.planned;
    cd += d.done;
    cumPlanned.push(cp);
    cumDone.push(cd);
  }

  const doneByDate = [...doneDates.entries()]
    .map(([date, done]) => ({ date, done }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const plan = (await isQuotaMode(slug)) ? await getPlanDays(slug) : null;
  const planDays = plan
    ? Object.entries(plan)
        .map(([date, planned]) => ({ date, planned }))
        .sort((a, b) => a.date.localeCompare(b.date))
    : undefined;

  return { days, doneByDate, cumPlanned, cumDone, planDays, totalPlanned: cp, totalDone: cd, pilotTotal, pilotDone };
}

export interface OperatorScheduleDate {
  date: string; // YYYY-MM-DD
  count: number; // 해당 운수사·날짜 설치 예정 대수
  routes: { route: string; count: number }[]; // 그날 설치하는 노선별 대수 (대수 내림차순)
}

export interface OperatorSchedule {
  operator: string;
  dates: OperatorScheduleDate[]; // 날짜 오름차순
}

// 운수사 협의사항 폼용 — 운수사별 설치 예정일 목록과 날짜별 대수·노선.
// 예정일 없는 차량의 운수사도 목록에 포함(dates가 빈 배열일 수 있음).
// groupOf를 주면 운수사 이름을 그 값으로 묶는다(배차표 '운수사 단위' — 영업소를 회사로 합침)
export async function loadOperatorSchedules(
  slug: string,
  groupOf: (operator: string) => string = (o) => o,
): Promise<OperatorSchedule[]> {
  const supabase = createServiceClient(slug);
  const vehicles = await fetchAll<{
    operator: string | null;
    route: string | null;
    planned_date: string | null;
  }>((from, to) =>
    supabase.from("vehicles").select("operator, route, planned_date").order("plate").range(from, to),
  );

  // 운수사 → 날짜 → 노선 → 대수
  const byOperator = new Map<string, Map<string, Map<string, number>>>();
  for (const v of vehicles) {
    const operator = groupOf(v.operator?.trim() || "미지정");
    const dates = byOperator.get(operator) ?? new Map<string, Map<string, number>>();
    if (v.planned_date) {
      const date = v.planned_date.slice(0, 10);
      const route = v.route?.trim() || "미지정";
      const routes = dates.get(date) ?? new Map<string, number>();
      routes.set(route, (routes.get(route) ?? 0) + 1);
      dates.set(date, routes);
    }
    byOperator.set(operator, dates);
  }

  return [...byOperator.entries()]
    .map(([operator, dates]) => ({
      operator,
      dates: [...dates.entries()]
        .map(([date, routeMap]) => {
          const routes = [...routeMap.entries()]
            .map(([route, count]) => ({ route, count }))
            .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route, "ko"));
          return { date, count: routes.reduce((s, r) => s + r.count, 0), routes };
        })
        .sort((a, b) => a.date.localeCompare(b.date)),
    }))
    .sort((a, b) => a.operator.localeCompare(b.operator, "ko"));
}
