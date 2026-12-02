// 설치 시작/완료 판정 + 팀즈 카드 발송 — '저장' 버튼(records saved=true)에서만 호출.
// (사진 장수 충족 시 자동 발송하던 방식은 2026-07-13 폐기 — 저장을 눌러야 발송)
//
// 충족(satisfied) = 해당 슬롯에 사진이 있거나, na_slots(단말기 없음)에 포함됨.
//   - 설치 시작 = 설치전 칸(기본 7개) + 차량 이상유무(기본 8종, 프로젝트 사진 양식 기준)(
//     사진 또는 check_na_slots '없음' 체크) 모두 충족
//   - 설치 완료 = 설치전 7 + 설치후 7 = 14개 표준 슬롯 모두 충족 (이상유무는 완료 판정 미포함)
// (커스텀 추가 슬롯은 시작/완료 판정에 포함하지 않음)
//
// 재발송: 카드 내용 지문(sig — 사진·비고·특이사항·팀명 등)을 records에 기록해두고,
// 다시 저장했을 때 지문이 달라졌으면(수정사항 있음) 같은 카드를 다시 보낸다.
// 완료 조건까지 충족되면 완료 카드만 보낸다(시작 카드 재발송 생략).
//
// 마이그레이션(migration_inspection.sql) 전 DB에서는 이상유무 조건을 건너뛰고
// 발송 여부도 기존처럼 *_notified_at 1회 기준으로 판정한다(폴백).

import { createHash } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/server";

import { sendStartCard, sendCompletionCard } from "@/lib/teams";
import { getInstallTeamsFull, getSlotConfig, getStartReport, getTeamInspectors, makeTeamNormalizer } from "@/lib/settings";
import { getProject, isDefault } from "@/lib/project";
import { workDateString } from "@/lib/work-day";

type SB = ReturnType<typeof createServiceClient>;

const fingerprint = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

// 이 차량을 맡은 검수자 — 설치시작 보고에서 설치팀별로 지정한 값(team_inspectors). 팀 배정이 없으면
// 옛 방식의 운수사별 배정(start_report_sent)을 보고, 그것도 없으면 공용방으로만 간다.
// 기준 업무일은 "설치를 시작한 시각"(start_notified_at). 완료 카드는 대개 값이 있으므로
// 업무일 경계(12시)를 넘겨 마무리 저장해도 시작한 날의 담당자에게 그대로 간다.
async function inspectorsFor(slug: string, operator: string, startedAt: string | null, team: string): Promise<string[]> {
  const op = operator.trim();
  const now = new Date();
  const dates = [workDateString(startedAt ?? now)];
  // 시작 카드 없이 한 번에 저장해 완료된 차량(start_notified_at 없음)은 기준 시각이 '지금'이라,
  // 12시를 넘겨 마무리하면 다음 업무일 키를 보게 된다. 그 경우만 직전 업무일을 한 번 더 본다.
  if (!startedAt) dates.push(workDateString(new Date(now.getTime() - 24 * 3600 * 1000)));
  // 기록의 팀 표기(구 "부천1"·신 "1팀 홍길동")를 배정표 키(현재 등록된 팀 라벨)로 정규화
  const label = makeTeamNormalizer(await getInstallTeamsFull(slug))(team);
  for (const d of dates) {
    const byTeam = (await getTeamInspectors(d, slug))[label];
    if (byTeam?.length) return byTeam;
    const byOp = op ? (await getStartReport(d, slug))[op] : undefined;
    if (byOp?.length) return byOp;
    if (byTeam || byOp) return []; // 그날 기록은 있는데 배정이 비어 있음 → 전날까지 보지 않음
  }
  return [];
}

// 팀즈 카드 사진 주소의 앞부분 — 팀즈 이미지 서버는 우리 서버(duckdns:5000, 비표준 포트) 이미지를 못 받아 깨진다(12/2 확인).
// 그래서 Vercel(443)이 /api/photo/* 만 우리 서버로 대신 받아 전달한다(vercel.json rewrites). 비우면 요청 주소 그대로.
const TEAMS_PHOTO_ORIGIN = process.env.TEAMS_PHOTO_ORIGIN ?? "https://atecmobilitycs-pjtphoto.vercel.app";

export async function notifyInstallProgress(opts: {
  supabase: SB;
  plate: string;
  origin: string;
  slug: string; // 프로젝트 — 응답 후 백그라운드에서 실행되므로 호출자가 명시
  force?: "start" | "complete"; // 시연 모드(기능 demoCards) — 조건·지문 무시하고 이 카드를 보낸다
}): Promise<void> {
  const { supabase, plate, origin, slug, force } = opts;
  // B820이 아닌 프로젝트는 카드 제목에 프로젝트명을 붙인다(공용 채팅방에서 구분)
  const projectName = isDefault(slug) ? undefined : (await getProject(slug))?.name;
  const cfg = await getSlotConfig(slug); // 프로젝트별 사진 양식(칸 구성)

  // 이상유무·지문 컬럼이 아직 없는 DB면 기존 컬럼만으로 재시도(폴백)
  let recRes = await supabase
    .from("records")
    .select(
      "operator, route, team, na_slots, check_na_slots, check_note, extra_note, start_notified_at, complete_notified_at, start_notified_sig, complete_notified_sig",
    )
    .eq("plate", plate)
    .maybeSingle();
  let hasCheckCols = true;
  if (
    recRes.error &&
    /check_na_slots|check_note|extra_note|notified_sig/i.test(recRes.error.message)
  ) {
    hasCheckCols = false;
    recRes = await supabase
      .from("records")
      .select("operator, route, team, na_slots, start_notified_at, complete_notified_at")
      .eq("plate", plate)
      .maybeSingle();
  }
  const rec = recRes.data as
    | {
        operator: string | null;
        route: string | null;
        team: string | null;
        na_slots: unknown;
        check_na_slots?: unknown;
        check_note?: string | null;
        extra_note?: string | null;
        start_notified_at: string | null;
        complete_notified_at: string | null;
        start_notified_sig?: string | null;
        complete_notified_sig?: string | null;
      }
    | null;
  if (!rec) return;

  const na = new Set<string>(Array.isArray(rec.na_slots) ? (rec.na_slots as string[]) : []);
  const checkNa = new Set<string>(
    Array.isArray(rec.check_na_slots) ? (rec.check_na_slots as string[]) : [],
  );
  const [photosRes, checkRes] = await Promise.all([
    supabase
      .from("photos")
      .select("slot_key, storage_path, label, section, sort_order")
      .eq("plate", plate),
    supabase.from("check_photos").select("slot_key, storage_path").eq("plate", plate),
  ]);
  const photoRows = photosRes.data;
  const present = new Set((photoRows ?? []).map((p) => p.slot_key));
  const checkPresent = new Set((checkRes.data ?? []).map((p) => p.slot_key));

  const satisfied = (slotKey: string) => present.has(slotKey) || na.has(slotKey);
  // 이상유무 조건 — 테이블이 없는 DB(마이그레이션 전)만 통과 처리(알림 누락 방지).
  // 일시적 조회 오류(네트워크 등)는 미충족으로 간주해 조기 발송을 막는다(다음 저장 때 재평가).
  const checkTableMissing =
    !!checkRes.error && /check_photos/i.test(checkRes.error.message);
  const checkOk =
    !hasCheckCols || checkTableMissing
      ? true
      : checkRes.error
        ? false
        : cfg.check.every((s) => checkPresent.has(s.slotKey) || checkNa.has(s.slotKey));
  // 설치 시작 카드 발송 시점(사진 양식 설정) — all: 특이사항 전부 + 설치 전 전부 / required: 사진 필수 칸 사진만 /
  // count: 특이사항+설치 전 사진 N장 이상(없음 체크는 세지 않음). 완료 카드 조건은 그대로.
  const sn = cfg.startNotify;
  const beforeKeys = new Set(cfg.before.map((s) => s.slotKey));
  const photoCount =
    (photoRows ?? []).filter((p) => beforeKeys.has(p.slot_key) || p.slot_key.startsWith("before_")).length +
    (checkRes.data ?? []).length;
  const started =
    sn.mode === "required"
      ? cfg.requiredCheckKeys.every((k) => checkPresent.has(k))
      : sn.mode === "count"
        ? photoCount >= sn.count
        : checkOk && cfg.before.every((s) => satisfied(s.slotKey));
  const completed =
    cfg.before.every((s) => satisfied(s.slotKey)) &&
    cfg.after.every((s) => satisfied(s.slotKey));

  const operator = (rec.operator as string) ?? "";
  const route = (rec.route as string) ?? "";
  const team = (rec.team as string) ?? "";
  const checkNote = rec.check_note ?? ""; // 차량이상 비고 — 시작/완료 카드에 표시
  const extraNote = rec.extra_note ?? ""; // 특이사항 — 시작/완료 카드에 표시

  // 카드 내용 지문 — 사진(파일ID)·없음체크·비고·특이사항·팀명·운수사·노선이 바뀌면 달라진다.
  const slotIds = (rows: { slot_key: string; storage_path?: string | null }[] | null) =>
    (rows ?? [])
      .map((p) => `${p.slot_key}:${p.storage_path ?? ""}`)
      .sort();
  const header = { operator, route, team, checkNote, extraNote };
  const beforeIds = slotIds(
    (photoRows ?? []).filter((p) => p.section === "before"),
  );
  const startSig = fingerprint({
    ...header,
    before: beforeIds,
    check: slotIds(checkRes.data ?? []),
    na: [...na].filter((k) => k.startsWith("before")).sort(),
    checkNa: [...checkNa].sort(),
  });
  // 추가 촬영 칸(타코케이블 Y자 등)의 '없음' 체크는 카드 내용에 안 나타나므로
  // 지문에서 제외 — 체크만 바뀌었는데 완료 카드가 재발송되는 것을 막는다.
  const extraKeys = new Set(cfg.afterExtra.map((s) => s.slotKey));
  const completeSig = fingerprint({
    ...header,
    photos: slotIds(photoRows ?? []),
    na: [...na].filter((k) => !extraKeys.has(k)).sort(),
  });

  // 발송 시각·지문 기록 (지문 컬럼 없는 DB면 시각만).
  // 이 기록이 실패하면 카드는 이미 나갔는데 '보냈다'는 표시가 없어, 다음 저장 때
  // 같은 카드가 또 나간다. 그래서 한 번 재시도하고, 그래도 실패하면 로그를 남긴다.
  const stamp = async (fields: Record<string, string>) => {
    const run = async (f: Record<string, string>) =>
      supabase.from("records").update(f).eq("plate", plate);
    let r = await run(fields);
    if (r.error && /notified_sig/i.test(r.error.message)) {
      const timesOnly = Object.fromEntries(
        Object.entries(fields).filter(([k]) => k.endsWith("_at")),
      );
      if (Object.keys(timesOnly).length > 0) r = await run(timesOnly);
      if (r.error) return;
    }
    if (r.error) {
      r = await run(fields); // 일시적 오류 대비 1회 재시도
      if (r.error) {
        console.warn(
          `[install-status] ${plate} 발송기록 실패(카드 중복 발송 가능): ${r.error.message}`,
        );
      }
    }
  };

  // 재발송 판정:
  //  - 지문이 저장돼 있으면 "지문이 달라졌을 때"(수정사항 있음) 재발송.
  //  - 지문이 없으면(최초 또는 지문 도입 전 발송분) 발송 이력이 없을 때만 —
  //    과거에 이미 카드가 나간 차량이 저장만 눌렀다고 중복 발송되지 않도록.
  const shouldSend = (sentAt: string | null, savedSig: string | null | undefined, sig: string) => {
    if (!hasCheckCols) return !sentAt;
    if (savedSig) return savedSig !== sig;
    return !sentAt;
  };

  // 설치 완료 — 14칸 충족: 완료 카드만 발송(시작 카드 재발송 생략)
  if (force ? force === "complete" : completed) {
    if (!force && !shouldSend(rec.complete_notified_at, rec.complete_notified_sig, completeSig)) {
      // 지문 도입 전 발송분: 현재 내용을 지문으로 기록해 이후 수정 감지 기준으로 삼는다
      if (hasCheckCols && rec.complete_notified_at && !rec.complete_notified_sig) {
        await stamp({ complete_notified_sig: completeSig });
      }
      return;
    }
    const photos = (photoRows ?? [])
      .filter((p) => p.storage_path && !na.has(p.slot_key))
      .sort((a, b) => {
        if (a.section !== b.section) return a.section === "before" ? -1 : 1;
        return (a.sort_order ?? 0) - (b.sort_order ?? 0);
      })
      .map((p) => ({
        url: `${TEAMS_PHOTO_ORIGIN || origin}/api/photo/${encodeURIComponent(p.storage_path)}`,
        label: (p.label as string) ?? "",
      }));
    // 종료시간 = 최초 완료 카드 발송 시각(재발송에도 유지), 소요시간 = 시작~종료
    const completedAt = rec.complete_notified_at ?? new Date().toISOString();
    try {
      await sendCompletionCard({
        operator,
        plate,
        route,
        team,
        checkNote,
        extraNote,
        startedAt: rec.start_notified_at,
        completedAt,
        photos,
        inspectors: await inspectorsFor(slug, operator, rec.start_notified_at, team),
        projectName,
        slug,
      });
    } catch {
      return; // 발송 실패 시 지문 미기록 → 다음 저장 때 재시도
    }
    await stamp({
      complete_notified_at: completedAt,
      complete_notified_sig: completeSig,
    });
    return;
  }

  // 설치 시작 — 설치전 7칸 + 이상유무 8칸 충족.
  // 이미 완료 카드가 나간 차량은 제외 — 재촬영으로 사진을 잠깐 지웠다 저장해도
  // 뒤늦은 '설치 시작' 카드가 나가지 않도록.
  if (force ? force === "start" : started) {
    if (!force && rec.complete_notified_at) return;
    if (!force && !shouldSend(rec.start_notified_at, rec.start_notified_sig, startSig)) {
      // 지문 도입 전 발송분: 현재 내용을 지문으로 기록해 이후 수정 감지 기준으로 삼는다
      if (hasCheckCols && rec.start_notified_at && !rec.start_notified_sig) {
        await stamp({ start_notified_sig: startSig });
      }
      return;
    }
    // 시작시간 = 최초 시작 카드 발송 시각(수정 재발송에도 유지 — 소요시간 계산 기준)
    const startedAt = rec.start_notified_at ?? new Date().toISOString();
    try {
      await sendStartCard({
        operator,
        plate,
        route,
        team,
        checkNote,
        extraNote,
        startedAt,
        inspectors: await inspectorsFor(slug, operator, rec.start_notified_at, team),
        projectName,
        slug,
      });
    } catch {
      return; // 발송 실패 시 지문 미기록 → 다음 저장 때 재시도
    }
    await stamp({
      start_notified_at: startedAt,
      start_notified_sig: startSig,
    });
  }
}

// 요청 헤더에서 앱 공개 origin 추출 (Teams가 사진을 받아갈 절대 URL용)
export function originFromRequest(req: Request): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : "";
}
