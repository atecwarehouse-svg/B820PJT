import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { fetchAll } from "@/lib/supabase/paginate";
import { parseScheduleBuffer } from "@/lib/import/parse-schedule";
import { prepareTemplateBuffer } from "@/lib/import/prepare-template";
import { checkAdminPassword, isAdmin } from "@/lib/admin-auth";
import { currentSlug, isDefault } from "@/lib/project";
import { getCustom, isQuotaMode } from "@/lib/settings";
import { countPlan, countPlanOps, getPlanDays, getPlanOps, mergePlan, savePlanDays, savePlanOps } from "@/lib/quota";
import { workDateString } from "@/lib/work-day";
import { TEMPLATE_BUCKET, templateObject, templateBackup } from "@/lib/template-path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CHUNK = 500;
const PAGE = 1000;

// 다운로드 템플릿 위치 (build-progress-xlsx.ts와 동일 규칙)

interface ChangeGroup {
  operator: string;
  from: string | null; // 기존 예정일 (YYYY-MM-DD) | null=미정
  to: string | null; // 변경 예정일
  count: number;
}

// 기존 DB에 없던 신규 차량 — 운수사·예정일로 묶어 차량번호까지 보여준다.
interface AddedGroup {
  operator: string;
  date: string | null;
  count: number;
  plates: string[]; // 최대 PLATE_LIMIT대 (초과분은 count로만)
}

const PLATE_LIMIT = 50;

// POST /api/import/schedule  (multipart/form-data: file=수정한 진행현황 xlsx, apply=true|false, pw=관리자 비밀번호)
//   관리자 비밀번호(pw) 또는 관리자 페이지 로그인 쿠키가 있어야 한다.
//   apply!=="true" → 미리보기: 파싱+변경내역만 계산(DB 미변경).
//   apply==="true" → 차량리스트 설치 예정일(I열)·시범설치를 vehicles에 반영(upsert)
//   + 차량리스트에서 빠진 차량은 삭제(수량 교정). 단 증차(is_added)와
//   설치기록·사진이 있는 차량은 보호(삭제하지 않고 미리보기에 알림만).
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get("file") as File | null;
  const apply = form.get("apply") === "true";
  const pw = String(form.get("pw") ?? "");
  // 최초 업로드(새 프로젝트 전용): 시범설치 판정 없음 + 전개일정 대상수량을 차량리스트에 맞춰 정리
  const foreign = !isDefault(currentSlug()); // B820이 아닌 프로젝트
  const initial = form.get("initial") === "true" && foreign;
  // 화면이 보낸 프로젝트 ID와 서버가 판별한 프로젝트가 다르면 거부 — 다른 프로젝트 DB·양식을 덮어쓰는 사고 방지
  const claimed = String(form.get("slug") ?? "").trim();
  if (claimed && claimed !== currentSlug()) {
    return NextResponse.json(
      { error: "프로젝트가 일치하지 않습니다(화면 " + claimed + ", 서버 " + currentSlug() + "). 페이지를 새로고침한 뒤 다시 올려주세요." },
      { status: 400 },
    );
  }
  if (!(await checkAdminPassword(pw)) && !(await isAdmin())) {
    return NextResponse.json({ error: "관리자 비밀번호가 올바르지 않습니다." }, { status: 401 });
  }
  if (!file) {
    return NextResponse.json({ error: "파일이 없습니다." }, { status: 400 });
  }

  let parsed;
  const buf = Buffer.from(await file.arrayBuffer());
  try {
    parsed = await parseScheduleBuffer(buf);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "엑셀을 읽을 수 없습니다." },
      { status: 400 },
    );
  }

  if (foreign) {
    for (const r of parsed.rows) r.is_pilot = false; // B820 시범설치 컷오프(2026-07-30)는 이 프로젝트와 무관
    parsed.pilotCount = 0;
  }
  if (parsed.rows.length === 0) {
    return NextResponse.json(
      { error: "차량리스트에서 차량을 찾지 못했습니다. 양식을 확인해주세요." },
      { status: 400 },
    );
  }

  const supabase = createServiceClient();

  // 1) 변경 비교·제외 판정용으로 반영 전 차량 전체를 읽어둔다 (plate→예정일·운수사·증차여부).
  //    is_added 컬럼이 없는 DB(migration_added.sql 미실행)면 빼고 재시도(폴백).
  const before = new Map<
    string,
    { plate: string; planned: string | null; operator: string; isAdded: boolean }
  >();
  let hasIsAdded = true;
  for (let from = 0; ; from += PAGE) {
    // 페이지마다 별도 쿼리라 고유 컬럼 정렬이 없으면 페이지 사이에 행이 겹치거나
    // 빠져 신규/삭제 판정이 어긋난다 (lib/supabase/paginate.ts와 같은 규칙).
    const select = () =>
      supabase
        .from("vehicles")
        .select(
          hasIsAdded ? "plate, planned_date, operator, is_added" : "plate, planned_date, operator",
        )
        .order("plate")
        .range(from, from + PAGE - 1);
    let { data, error } = await select();
    if (error && hasIsAdded && /is_added/i.test(error.message)) {
      hasIsAdded = false;
      ({ data, error } = await select());
    }
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data || data.length === 0) break;
    for (const v of data as unknown as {
      plate: string;
      planned_date: string | null;
      operator: string | null;
      is_added?: boolean | null;
    }[]) {
      before.set(v.plate, {
        plate: v.plate,
        planned: v.planned_date ? String(v.planned_date).slice(0, 10) : null,
        operator: v.operator ?? "",
        isAdded: Boolean(v.is_added),
      });
    }
    if (data.length < PAGE) break;
  }

  // 원본 계획(날짜별 합의 수량) — 아래 1-1이 예정일을 바꾸기 전, 올린 파일 날짜 그대로 센다(반영 시 보관).
  const filePlan = countPlan(parsed.rows.map((r) => r.planned_date));
  const filePlanOps = countPlanOps(parsed.rows); // 운수사별 — 설치계획·시작 보고용

  // 1-1) 수량 차감 방식(quota_mode): 착수·완료한 차량(records 있음)의 예정일은 앱이 실제에 맞춰
  //      재배정한 값이므로 파일의 명목 날짜로 덮어쓰지 않는다(미리보기 집계·반영 모두 기존 값 유지).
  if (await isQuotaMode()) {
    const started = new Set(
      (await fetchAll<{ plate: string }>((from, to) =>
        supabase.from("records").select("plate").order("plate").range(from, to),
      )).map((r) => r.plate),
    );
    for (const r of parsed.rows) {
      const kept = started.has(r.plate) ? before.get(r.plate)?.planned : null;
      if (kept) r.planned_date = kept; // 기존 예정일이 없던 차량(증차·설정 전 착수)은 파일 날짜를 받는다
    }
  }

  // 2) 변경 내역 집계: 예정일이 바뀐 차량을 운수사·(기존→변경) 날짜로 묶는다.
  const groupMap = new Map<string, ChangeGroup>();
  const addedMap = new Map<string, AddedGroup>();
  let added = 0; // 기존에 없던 신규 차량
  let changedCount = 0;
  for (const r of parsed.rows) {
    if (!before.has(r.plate)) {
      added++;
      const akey = `${r.operator}|${r.planned_date}`;
      const a = addedMap.get(akey) ?? {
        operator: r.operator,
        date: r.planned_date,
        count: 0,
        plates: [],
      };
      a.count++;
      if (a.plates.length < PLATE_LIMIT) a.plates.push(r.plate);
      addedMap.set(akey, a);
      continue;
    }
    const from = before.get(r.plate)?.planned ?? null;
    const to = r.planned_date;
    if (from === to) continue; // 변경 없음
    changedCount++;
    const key = `${r.operator}|${from}|${to}`;
    const g = groupMap.get(key) ?? { operator: r.operator, from, to, count: 0 };
    g.count++;
    groupMap.set(key, g);
  }
  const changes = [...groupMap.values()].sort(
    (a, b) => b.count - a.count || a.operator.localeCompare(b.operator),
  );
  const addedList = [...addedMap.values()].sort(
    (a, b) => b.count - a.count || a.operator.localeCompare(b.operator),
  );

  // 3) 차량리스트에서 빠진 차량 = 제외(삭제) 대상. 증차(is_added)는 엑셀에 없어도 보호,
  //    설치기록·사진이 있는 차량도 보호(작업 데이터 유실 방지 — 알림만).
  const filePlates = new Set(parsed.rows.map((r) => r.plate));
  const candidates = [...before.values()].filter((v) => !filePlates.has(v.plate) && !v.isAdded);
  const toRemove: typeof candidates = [];
  const protectedPlates: string[] = [];
  if (candidates.length > 0) {
    const started = new Set<string>();
    const candPlates = candidates.map((v) => v.plate);
    // in() 필터는 GET 쿼리스트링이라 한글 차량번호를 많이 담으면 URL 길이 초과로 실패 → 100대씩.
    const IN_CHUNK = 100;
    for (let i = 0; i < candPlates.length; i += IN_CHUNK) {
      const slice = candPlates.slice(i, i + IN_CHUNK);
      for (const table of ["records", "photos"] as const) {
        // 사진은 100대만 돼도 1,000행을 넘어 1회 요청 상한에 조용히 잘린다 —
        // 잘리면 사진 있는 차량이 보호 대상에서 빠져 삭제될 수 있으므로 전수 페이지네이션.
        try {
          // records는 plate가 PK(id 없음), photos는 id가 PK — 고유 컬럼으로 정렬
          const orderCol = table === "records" ? "plate" : "id";
          const rows = await fetchAll<{ plate: string }>((from, to) =>
            supabase.from(table).select("plate").in("plate", slice).order(orderCol).range(from, to),
          );
          for (const r of rows) started.add(r.plate);
        } catch (e) {
          return NextResponse.json(
            { error: e instanceof Error ? e.message : "조회 실패" },
            { status: 500 },
          );
        }
      }
    }
    for (const v of candidates) {
      if (started.has(v.plate)) protectedPlates.push(v.plate);
      else toRemove.push(v);
    }
  }
  const removedMap = new Map<string, { operator: string; count: number; plates: string[] }>();
  for (const v of toRemove) {
    const g = removedMap.get(v.operator) ?? { operator: v.operator, count: 0, plates: [] };
    g.count++;
    g.plates.push(v.plate);
    removedMap.set(v.operator, g);
  }
  const removed = [...removedMap.values()].sort(
    (a, b) => b.count - a.count || a.operator.localeCompare(b.operator),
  );

  const withDate = parsed.rows.filter((r) => r.planned_date).length;
  const summary = {
    total: parsed.rows.length, // 양식의 차량 수(반영 대상)
    withDate,
    pilot: parsed.pilotCount,
    skipped: parsed.skipped,
    added,
    addedList,
    changedCount,
    changes,
    removedCount: toRemove.length,
    removed,
    protectedPlates,
  };

  // 미리보기(apply=false): DB 변경 없이 변경내역만 반환.
  // + 이 파일이 다운로드 양식(템플릿)으로 교체 가능한지 미리 알려준다.
  // 새 프로젝트(B820 아님)의 저장 양식 = 올린 파일의 차량리스트 그대로. 진행현황 엑셀은 다운로드 때
  // 마스터 양식(설치 진행현황·전개일정·일자별 현황)에 차량리스트 ⊕ DB 완료를 넣어 새로 만든다(lib/export/v2-form.ts).
  const ownForm = foreign && (await getCustom()).flags.ownForm; // 다운로드 = 올린 엑셀 그대로(lib/export/own-form.ts)
  const v2Note = () => {
    const ops = new Set(parsed.rows.map((r) => r.operator)).size;
    const days = new Set(parsed.rows.map((r) => r.planned_date).filter(Boolean)).size;
    return (
      `차량리스트 ${parsed.rows.length.toLocaleString()}대(운수사 ${ops}곳, 설치 예정일 ${days}일)` +
      (parsed.excluded ? ` · 설치 대상이 아닌(제외·말소) ${parsed.excluded}대는 등록하지 않습니다` : "") +
      (ownForm
        ? ". 진행현황 엑셀은 다운로드 때 이 파일 그대로(설치 완료여부·완료일·기준일만 채워서) 내려받습니다. 계획·일정이 바뀌면 엑셀을 다시 올려 주세요."
        : ". 진행현황 엑셀(설치 진행현황·전개일정·일자별 현황)은 다운로드 때 이 차량리스트 기준으로 자동 생성됩니다.")
    );
  };
  if (!apply) {
    const t = await prepareTemplateBuffer(buf, { checkOnly: true, legacy: !foreign });
    return NextResponse.json({
      applied: false,
      ...summary,
      initial,
      template: {
        ok: t.ok,
        reason: t.reason,
        warn: foreign ? undefined : t.warn,
        initialNote: foreign && t.ok ? v2Note() : undefined,
      },
    });
  }

  // 적용(apply=true): 실제 반영(upsert).
  // 마이그레이션 전 DB에 아직 없을 수 있는 컬럼(list_no·tacho)은 에러 시 빼고 재시도(폴백).
  let done = 0;
  const optional = { list_no: true, tacho: true };
  const shape = (rows: typeof parsed.rows) =>
    rows.map(({ list_no, tacho, ...rest }) => ({
      ...rest,
      ...(optional.list_no ? { list_no } : {}),
      ...(optional.tacho ? { tacho } : {}),
    }));
  for (let i = 0; i < parsed.rows.length; i += CHUNK) {
    const chunk = parsed.rows.slice(i, i + CHUNK);
    let { error } = await supabase.from("vehicles").upsert(shape(chunk), { onConflict: "plate" });
    // 없는 컬럼이 여러 개일 수 있어 컬럼당 1회씩 재시도
    for (const key of ["list_no", "tacho"] as const) {
      if (error && optional[key] && new RegExp(key, "i").test(error.message)) {
        optional[key] = false;
        ({ error } = await supabase
          .from("vehicles")
          .upsert(shape(chunk), { onConflict: "plate" }));
      }
    }
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    done += chunk.length;
  }

  // 제외 차량 삭제 — 미리보기에서 보여준 목록 그대로 (records/photos 있는 차량은 위에서 제외됨).
  // in() 필터 URL 길이 제한 때문에 100대씩 나눠 삭제.
  for (let i = 0; i < toRemove.length; i += 100) {
    const plates = toRemove.slice(i, i + 100).map((v) => v.plate);
    const { error } = await supabase.from("vehicles").delete().in("plate", plates);
    if (error) {
      return NextResponse.json({ error: `제외 차량 삭제 실패: ${error.message}` }, { status: 500 });
    }
  }

  // 원본 계획 보관 — 수량 차감 방식의 리포트 누적 계획 기준(lib/quota.ts). 지난 날짜는 이전 보관값 유지.
  // 단 '올린 양식 그대로'(ownForm)는 엑셀이 계획 원본이라 파일 값 그대로 — 사무실이 지난 날짜 계획을 고쳐 올리면
  // 그대로 따라가야 엑셀 누적 계획과 같다(12/07 파일: 11/30 16→15·12/10 +1인데 앱 누적이 1대 많았음).
  // 실패해도 일정 반영은 유지(누적 계획이 예정일 대수로 폴백될 뿐).
  try {
    const today = workDateString(new Date());
    await savePlanDays(ownForm ? filePlan : mergePlan(await getPlanDays(), filePlan, today));
    await savePlanOps(ownForm ? filePlanOps : mergePlan(await getPlanOps(), filePlanOps, today));
  } catch (e) {
    console.error("[import/schedule] 원본 계획 보관 실패", e instanceof Error ? e.message : e);
  }

  // 대시보드 집계(60초 캐시)를 즉시 갱신 — 없으면 업로드 직후 총대수가 옛 숫자로 보인다.
  revalidateTag("dashboard");

  // 다운로드 양식(템플릿) 자동 교체 — 업로드 파일이 완전한 양식이면 그 파일이 곧 최신 양식이다.
  // (노선명 변경·일정 재편성을 DB에만 반영하고 템플릿이 옛 버전으로 남으면
  //  전개일정 대상수량 보정이 어긋나 총대수가 틀어지는 문제 방지 — 2026-07-13 실사례)
  // 교체 실패는 일정 반영을 되돌리지 않고 안내만 한다.
  let templateReplaced = false;
  let templateNote: string | undefined;
  try {
    const prep = await prepareTemplateBuffer(buf, { legacy: !foreign });
    if (!prep.ok || !prep.buffer) {
      templateNote = prep.reason;
    } else {
      const tplBuffer = prep.buffer;
      const initialNote = foreign ? v2Note() : undefined;
      const storage = supabase.storage.from(TEMPLATE_BUCKET);
      // 프로젝트별 양식 경로 — B820은 progress-template.xlsx, 그 외는 <slug>/progress-template.xlsx
      const TEMPLATE_OBJECT = templateObject(currentSlug());
      const TEMPLATE_BACKUP = templateBackup(currentSlug());
      // 직전 템플릿 백업 — copy는 대상이 있으면 실패하므로 임시 이름으로 뜬 뒤 갈아끼운다.
      // 백업을 먼저 지우고 copy가 실패하면 백업 없이 덮어쓰게 되므로 순서가 중요하다.
      const tmpBackup = TEMPLATE_BACKUP.replace(/\.xlsx$/, ".new.xlsx");
      await storage.remove([tmpBackup]);
      const { error: copyError } = await storage.copy(TEMPLATE_OBJECT, tmpBackup);
      if (!copyError) {
        await storage.remove([TEMPLATE_BACKUP]);
        await storage.move(tmpBackup, TEMPLATE_BACKUP);
      }
      const { error: upError } = await storage.upload(TEMPLATE_OBJECT, tplBuffer, {
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        upsert: true,
      });
      if (upError) {
        templateNote = `다운로드 양식 교체 실패(${upError.message}) — 일정만 반영되었습니다.`;
      } else {
        templateReplaced = true;
        templateNote = foreign ? initialNote : prep.warn;
      }
    }
  } catch (e) {
    templateNote = `다운로드 양식 교체 실패(${e instanceof Error ? e.message : "알 수 없는 오류"}) — 일정만 반영되었습니다.`;
  }

  return NextResponse.json({ applied: true, updated: done, templateReplaced, templateNote, ...summary });
}
