// 팀즈 설치 진행 현황 카드 전송 — 공유 버튼/크론이 공유하는 로직.

import type { DailyReport, ServiceCheck } from "./report";
import { noteBullet, serviceCheckRows } from "./report";
import {
  completionSheet,
  planSheet,
  sheetToCard,
  startSheet,
  type PlanSheetInput,
  type StartSheetInput,
} from "./report-sheet";
export type { PlanReportGroup } from "./report-sheet";
import type { VocOperatorSummary } from "./voc";
import { VOC_RATINGS, starBar } from "./voc";
import { isNewModem } from "./modem";
import { CONSULT_META, childVisible, consultTitle, type ConsultField } from "./consultation-form";
import { INSPECTORS_KEY, TEAMS_ROOM_KEY, getSetting } from "./settings";
import { currentSlug, isDefault } from "./project";
import { createServiceClient } from "./supabase/server";

// 운수사 VOC 요약 → 팀즈 카드 블록. 항목별 평균 별점은 FactSet(라벨·별점 2열)로
// 그려 별점 열이 세로로 정렬되게 한다. 개별 의견·특이사항은 자유 텍스트라 TextBlock.
// VOC 등록 카드(sendVocCard)와 금일완료 2차 카드가 공유한다.
function vocSummaryBlocks(
  s: VocOperatorSummary,
  headSpacing: "Small" | "Medium",
): unknown[] {
  const blocks: unknown[] = [
    {
      type: "TextBlock",
      weight: "Bolder",
      text: `${s.operator} : ${s.avg !== null ? starBar(s.avg) : "평가 없음"} (${s.vehicles}대 중 ${s.rated}대 응답)`,
      spacing: headSpacing,
      wrap: true,
    },
  ];
  const facts = VOC_RATINGS.filter((r) => s.averages[r.key] !== undefined).map(
    (r) => ({
      title: r.label,
      value: starBar(s.averages[r.key]!),
    }),
  );
  if (facts.length) {
    blocks.push({ type: "FactSet", spacing: "Small", facts });
  }
  for (const c of s.comments) {
    blocks.push({
      type: "TextBlock",
      text: `${c.plate}${c.route ? ` (${c.route})` : ""} : ${c.comment}`,
      isSubtle: true,
      spacing: "None",
      wrap: true,
    });
  }
  if (s.notes) {
    blocks.push({
      type: "TextBlock",
      text: `특이사항 : ${s.notes}`,
      isSubtle: true,
      spacing: "Small",
      wrap: true,
    });
  }
  return blocks;
}

// ── 검수자별 채팅방 ─────────────────────────────────────────
// 기본값: TEAMS_INSPECTOR_WEBHOOKS = {"김준영":"https://…", …}  (환경변수 하나에 JSON, 기존 4명)
// 프로젝트별로 관리자 '검수자' 탭에서 바꾸면 app_settings.inspectors(같은 JSON 형식)가 환경변수를 통째로 대신한다.
// 키(이름)가 곧 설치시작 보고 화면의 담당자 선택지. 미설정·형식 오류면 빈 값 —
// 대시보드 렌더 중에 호출되므로 절대 throw하지 않는다.
// 이름으로 조회하는 맵이라 프로토타입 없는 객체로 만든다 — 일반 객체면 "toString" 같은
// 이름을 조회했을 때 URL 대신 함수가 나온다(settings.ts parseStartReport와 같은 이유).
export function parseInspectorMap(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  let v: unknown;
  try {
    v = JSON.parse(raw || "{}");
  } catch {
    return out;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, url] of Object.entries(v as Record<string, unknown>)) {
    if (k.trim() && typeof url === "string" && url.startsWith("https://"))
      out[k.trim()] = url;
  }
  return out;
}

// 검수자 교체 — 개인방(웹훅)은 그대로 두고 이름만 바뀐 경우. 환경변수 JSON 키를 고치고 재배포하면 지워도 된다.
// 11/3 황문환 → 손승호 (방에서 황문환 제거·손승호 초대, 웹훅 동일)
const INSPECTOR_RENAMES: Record<string, string> = { 황문환: "손승호" };

/** 환경변수 기본 검수자(기존 4명) — 교체된 이름은 바꿔서 돌려준다 */
export function defaultInspectorMap(): Record<string, string> {
  const raw = parseInspectorMap(process.env.TEAMS_INSPECTOR_WEBHOOKS);
  const out: Record<string, string> = Object.create(null);
  for (const [name, url] of Object.entries(raw)) out[INSPECTOR_RENAMES[name] ?? name] = url;
  return out;
}

/** 현재 프로젝트의 검수자 이름 → 개인방 웹훅. 설정값이 있으면 그것만, 없으면 환경변수 기본 */
export async function inspectorWebhooks(slug?: string): Promise<Record<string, string>> {
  const raw = await getSetting(INSPECTORS_KEY, slug);
  return raw === null ? defaultInspectorMap() : parseInspectorMap(raw);
}

/** 등록된 검수자 이름 목록 (설치시작 보고 담당자 선택지 · 서버에서만 호출). */
export async function inspectorNames(slug?: string): Promise<string[]> {
  return Object.keys(await inspectorWebhooks(slug));
}

/** 담당 검수자 이름 → 개인방 웹훅 URL. except(공용방)와 같은 주소는 제외.
 *  공백 차이로 같은 방에 두 번 보내지 않도록 양쪽 다 trim 후 비교한다. */
async function inspectorUrls(names: string[] | undefined, except: string, slug?: string): Promise<string[]> {
  if (!names?.length) return [];
  const map = await inspectorWebhooks(slug);
  const shared = except.trim();
  return [
    ...new Set(
      names
        // 교체 전 이름으로 저장된 배정(당일 보고분)도 새 이름의 방으로 간다
        .map((n) => map[INSPECTOR_RENAMES[n.trim()] ?? n.trim()]?.trim())
        .filter((u): u is string => !!u && u !== shared),
    ),
  ];
}

// 웹훅이 응답하지 않고 매달리면 함수가 통째로 죽어 카드 발송 기록(지문)이 남지 않고,
// 다음 저장 때 공용방에 같은 카드가 또 나간다. 그래서 반드시 시간 제한을 건다.
// 이 파일의 모든 전송은 post()를 거친다 — 맨 fetch를 쓰면 시간 제한이 빠져
// 웹훅이 응답을 안 줄 때 요청 전체가 함수 한도(60초)까지 매달렸다 504로 끝난다.
const POST_TIMEOUT_MS = 10_000;

/** 카드용 시각 "10/26 11:16"(KST). ko-KR 기본 서식 "10. 26. 오전 11:16" 은 FactSet 값 맨 앞 "10. " 이 팀즈 마크다운 번호목록으로 먹혀 "10. z" 처럼 깨진다. */
export function kstStamp(d = new Date()): string {
  const day = d.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }); // YYYY-MM-DD
  const hm = d.toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false });
  return `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))} ${hm}`;
}

// 프로젝트 전용 팀즈 방(app_settings.teams_room) — 행이 있으면 그 프로젝트의 모든 카드(공용·검수자·호출방)가
// 이 주소 하나로만 간다. 빈 값 = 발송 안 함(데모 기본). 행이 없으면 기존 환경변수 방(B820·B830).
// 조회 오류를 '행 없음'으로 보면 실제 회사 방으로 새므로 오류는 throw(카드 전송 실패와 같게 처리된다).
// slug 없이 요청 밖(크론·백그라운드)에서 부르면 b820으로 판정되니 그런 호출부는 slug를 꼭 넘길 것.
async function roomOverride(slug?: string): Promise<string | null> {
  let s = slug;
  if (!s) {
    try {
      s = currentSlug();
    } catch {
      return null;
    }
  }
  if (isDefault(s)) return null;
  const { data, error } = await createServiceClient(s)
    .from("app_settings")
    .select("value")
    .eq("key", TEAMS_ROOM_KEY)
    .maybeSingle();
  if (error) throw new Error(`팀즈 방 설정 조회 실패: ${error.message}`);
  return data ? String(data.value ?? "").trim() : null;
}

// ── ATEC 테마(wms-nextjs 카드와 같은 모양) — 모든 카드가 post()를 거치므로 여기서 한 번에 입힌다 ──
// 맨 위 ATEC 로고 · 첫 줄 제목은 크게(앞 이모지 제거) · 맨 바깥 FactSet은 회색 강조 상자 · 맨 아래 '앱 이름 | 시각' 줄.
// 로고는 팀즈 서버가 직접 받아 간다 — 우리 서버(duckdns:5000, 비표준 포트)는 팀즈가 못 받아 깨졌다(12/2).
// 그래서 팀즈에서 보이는 것이 확인된 wms 앱(443)의 같은 파일을 쓴다. ATEC_LOGO_URL 환경변수로 바꿀 수 있음.
const ATEC_LOGO_URL = process.env.ATEC_LOGO_URL || "https://amwarehouse.vercel.app/atec_wordmark.png";
const LEAD_EMOJI = /^(?:\p{Extended_Pictographic}|️|‍|\s)+/u;
type Block = Record<string, unknown>;

export function atecTheme(card: unknown): unknown {
  const c = card as { attachments?: { content?: { body?: Block[] } }[] };
  const att = c?.attachments?.[0];
  const body = att?.content?.body;
  if (!att || !Array.isArray(body)) return card;
  const themed = body.map((b, i): Block => {
    if (i === 0 && b.type === "TextBlock")
      return { ...b, text: String(b.text ?? "").replace(LEAD_EMOJI, ""), size: "ExtraLarge", weight: "Bolder", spacing: "Small" };
    if (b.type === "FactSet") return { type: "Container", style: "emphasis", bleed: true, spacing: "Medium", items: [b] };
    return b;
  });
  const footer = {
    type: "ColumnSet",
    spacing: "Medium",
    separator: true,
    columns: [
      { type: "Column", width: "stretch", items: [{ type: "TextBlock", text: "ATEC 프로젝트 산출물 관리", size: "Small", isSubtle: true, wrap: true }] },
      { type: "Column", width: "auto", items: [{ type: "TextBlock", text: kstStamp(), size: "Small", isSubtle: true }] },
    ],
  };
  const logo = { type: "Image", url: ATEC_LOGO_URL, altText: "ATEC", height: "22px" };
  return { ...c, attachments: [{ ...att, content: { ...att.content, body: [logo, ...themed, footer] } }, ...c.attachments!.slice(1)] };
}

async function post(url: string, card: unknown, what: string, slug?: string): Promise<void> {
  const room = await roomOverride(slug);
  if (room === "") return; // 이 프로젝트는 팀즈 발송 끔
  const res = await fetch(room ?? url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(atecTheme(card)),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Teams ${what} 응답 ${res.status} ${t.slice(0, 160)}`);
  }
}

// 공용방 + 담당 검수자 개인방으로 같은 카드를 보낸다.
// 공용방 실패만 throw — 개인방 실패까지 던지면 install-status가 지문을 기록하지 못해
// 다음 저장 때 공용방에 같은 카드가 중복 발송된다.
async function postToRooms(
  sharedUrl: string,
  card: unknown,
  what: string,
  inspectors?: string[],
  slug?: string, // 요청 밖(응답 후 백그라운드)에서 호출될 때 프로젝트 명시
): Promise<void> {
  await post(sharedUrl, card, what, slug);
  if ((await roomOverride(slug)) !== null) return; // 전용 방 프로젝트는 그 방 하나로만(검수자 개인방 생략)
  await Promise.allSettled(
    (await inspectorUrls(inspectors, sharedUrl, slug)).map((u) => post(u, card, what)),
  );
}

export interface ProgressCardData {
  label: string; // 날짜 라벨 (예: "9/17 (수)")
  todayPlanned: number;
  inProgress: number;
  todayDone: number; // 금일 완료 (저장 + 설치 전·후 사진 전부 충족, 현재 업무일)
  complete: number; // 누적 완료
  remain: number;
  projectName?: string; // 카드 제목의 프로젝트명 (기본 "B820")
  slug: string; // 프로젝트 — 전용 팀즈 방 판정(크론은 요청 헤더가 없어 꼭 필요)
}

export async function sendProgressCard(d: ProgressCardData): Promise<void> {
  const url = process.env.TEAMS_WEBHOOK_URL;
  if (!url)
    throw new Error("팀즈 웹후크가 설정되지 않았습니다. (TEAMS_WEBHOOK_URL)");

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              text: `🚌 ${d.projectName ?? "B820"} 단말기 설치 진행 현황`,
              wrap: true,
            },
            {
              type: "TextBlock",
              text: d.label ? `${d.label} 기준` : "현재 기준",
              isSubtle: true,
              spacing: "None",
              wrap: true,
            },
            {
              type: "FactSet",
              facts: [
                {
                  title: "금일 설치계획",
                  value: `${d.todayPlanned.toLocaleString()}대`,
                },
                {
                  title: "진행중",
                  value: `${d.inProgress.toLocaleString()}대`,
                },
                {
                  title: "금일완료",
                  value: `${d.todayDone.toLocaleString()}대`,
                },
                {
                  title: "누적완료",
                  value: `${d.complete.toLocaleString()}대`,
                },
                {
                  title: "잔여(설치대상)",
                  value: `${d.remain.toLocaleString()}대`,
                },
              ],
            },
          ],
        },
      },
    ],
  };

  await post(url, card, "진행현황", d.slug);
}

// 설치 시작 보고 카드 — 진행현황 카드와 같은 채팅방(설치 진행중 공유방, TEAMS_WEBHOOK_URL).
// 대시보드 '설치시작 보고' 버튼에서 금일 작업 시작을 알릴 때 사용.
// 모양은 보고용 이미지와 같은 Sheet(lib/report-sheet.ts startSheet) — 카드와 이미지가 늘 같게 나온다.
export async function sendStartReportCard(d: StartSheetInput & { projectLabel?: string }): Promise<void> {
  const url = process.env.TEAMS_WEBHOOK_URL;
  if (!url)
    throw new Error("팀즈 웹후크가 설정되지 않았습니다. (TEAMS_WEBHOOK_URL)");
  await post(url, sheetToCard(startSheet(d, d.projectLabel)), "시작보고");
}

// 금일 설치 완료 보고 카드 — 진행현황·설치시작 보고 카드와 같은 채팅방(설치 진행중 공유방, TEAMS_WEBHOOK_URL).
// 금일 완료 리포트 1차(팀즈만)·2차(메일과 함께) 발송 시 전송.
// 모양은 보고용 이미지와 같은 Sheet(lib/report-sheet.ts completionSheet).
export async function sendCompletionReportCard(
  r: DailyReport,
  notes: string,
  check?: ServiceCheck,
  vocs?: VocOperatorSummary[], // 2차 발송에서만 전달 — 운수사 VOC 섹션
  projectLabel?: string, // 머리띠 "[…]" — 메일·보고용 이미지와 같은 문구(없으면 B820 문구)
): Promise<void> {
  const url = process.env.TEAMS_WEBHOOK_URL;
  if (!url)
    throw new Error("팀즈 웹후크가 설정되지 않았습니다. (TEAMS_WEBHOOK_URL)");
  await post(url, sheetToCard(completionSheet(r, notes, check, vocs, projectLabel)), "완료보고");
}

// 특이사항 텍스트 → 카드 표기용 불릿 목록 (빈 값이면 "- 없음")
function bulletText(notes?: string): string {
  const s = notes?.trim();
  if (!s) return "- 없음";
  return s.split(/\r?\n/).map(noteBullet).filter(Boolean).join("\n");
}

// 첫 운행시작 전 점검사항 공유 카드 — 설치 진행중 공유방(TEAMS_WEBHOOK_URL).
// 금일완료 리포트의 운행시작 점검과 같은 ServiceCheck·serviceCheckRows를 쓴다.
export async function sendServiceStartCard(d: {
  check: ServiceCheck;
  notes?: string;
}): Promise<void> {
  const url = process.env.TEAMS_WEBHOOK_URL;
  if (!url)
    throw new Error("팀즈 웹후크가 설정되지 않았습니다. (TEAMS_WEBHOOK_URL)");

  const rows = serviceCheckRows(d.check);
  // 이상 항목 증상은 카드 하단에 붉게 별도 표기
  const issues: string[] = [];
  if (d.check.bisStatus === "issue") {
    issues.push(`- BIS(인천): ${d.check.bisSymptom?.trim() || "증상 미기재"}`);
  }
  if (d.check.kakaoStatus === "issue") {
    issues.push(
      `- 카카오(초정밀): ${d.check.kakaoSymptom?.trim() || "증상 미기재"}`,
    );
  }
  const reportedAt = new Date().toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
  });

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              text: "첫 운행시작 전 점검사항 공유",
              wrap: true,
            },
            {
              type: "TextBlock",
              text: `${reportedAt} 점검`,
              isSubtle: true,
              spacing: "None",
              wrap: true,
            },
            ...(rows.length
              ? [
                  {
                    type: "FactSet",
                    facts: rows.map((r) => ({
                      title: r.title,
                      value: r.value,
                    })),
                  },
                ]
              : []),
            {
              type: "TextBlock",
              text: "※ 기본요금은 버스 문에 붙어있는 요금과 동일한지 확인",
              isSubtle: true,
              size: "Small",
              spacing: "None",
              wrap: true,
            },
            ...(issues.length
              ? [
                  {
                    type: "TextBlock",
                    weight: "Bolder",
                    color: "Attention",
                    text: "○ 이상 증상",
                    spacing: "Medium",
                    wrap: true,
                  },
                  {
                    type: "TextBlock",
                    color: "Attention",
                    text: issues.join("\n"),
                    spacing: "None",
                    wrap: true,
                  },
                ]
              : []),
            {
              type: "TextBlock",
              weight: "Bolder",
              text: "○ 특이사항",
              spacing: "Medium",
              wrap: true,
            },
            {
              type: "TextBlock",
              text: bulletText(d.notes),
              spacing: "None",
              wrap: true,
            },
          ],
        },
      },
    ],
  };

  await post(url, card, "운행시작");
}

// 운수사 VOC 등록 알림 카드 — 설치 진행중 공유방(TEAMS_WEBHOOK_URL).
// VOC 내용은 담지 않고 '등록되었습니다'만 알린다(내용은 관리자 페이지에서 확인).
// 부제는 노선별로 "영업소 00노선 7/19 (일) (6대)" 형식.
export interface VocCardData {
  operator: string;
  label: string; // 설치일 라벨 (예: "7/19 (일)")
  groups: { route?: string; count: number }[]; // 노선별 대수
  summary?: VocOperatorSummary; // 평균 별점 등 요약
}

export async function sendVocCard(d: VocCardData): Promise<void> {
  const url = process.env.TEAMS_WEBHOOK_URL;
  if (!url)
    throw new Error("팀즈 웹후크가 설정되지 않았습니다. (TEAMS_WEBHOOK_URL)");

  const lines = (d.groups.length ? d.groups : [{ count: 0 }]).map((g) =>
    [d.operator, g.route ? `${g.route}노선` : "", d.label, `(${g.count}대)`]
      .filter(Boolean)
      .join(" "),
  );

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              text: "VOC가 등록되었습니다",
              wrap: true,
            },
            ...lines.map((text) => ({
              type: "TextBlock",
              text,
              spacing: "None",
              wrap: true,
            })),
            // 요약 — 전체 평균과 항목별 평균(FactSet 정렬), 개별 의견
            ...(d.summary ? vocSummaryBlocks(d.summary, "Medium") : []),
          ],
        },
      },
    ],
  };

  await post(url, card, "VOC");
}

// ISO 시각 → KST "HH:MM" — 설치 시작/완료 카드의 시간 표기용
function kstHM(iso: string): string {
  return new Date(iso).toLocaleTimeString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// 시작~종료 소요시간 → "00시간00분"
function elapsedLabel(startIso: string, endIso: string): string {
  const min = Math.max(
    0,
    Math.round((+new Date(endIso) - +new Date(startIso)) / 60000),
  );
  const h = String(Math.floor(min / 60)).padStart(2, "0");
  const m = String(min % 60).padStart(2, "0");
  return `${h}시간${m}분`;
}

// 차량이상 비고·특이사항 블록 — 설치 시작/완료 카드가 공유.
// 차량이상 비고는 결함 알림이므로 붉은색(Attention)으로 강조.
function noteBlocks(d: { checkNote?: string; extraNote?: string }): unknown[] {
  const blocks: unknown[] = [];
  if (d.checkNote?.trim()) {
    blocks.push(
      {
        type: "TextBlock",
        weight: "Bolder",
        color: "Attention",
        text: "○ 차량이상 비고",
        spacing: "Small",
        wrap: true,
      },
      {
        type: "TextBlock",
        color: "Attention",
        text: d.checkNote.trim(),
        spacing: "None",
        wrap: true,
      },
    );
  }
  if (d.extraNote?.trim()) {
    blocks.push(
      {
        type: "TextBlock",
        weight: "Bolder",
        text: "○ 특이사항",
        spacing: "Small",
        wrap: true,
      },
      {
        type: "TextBlock",
        text: d.extraNote.trim(),
        spacing: "None",
        wrap: true,
      },
    );
  }
  return blocks;
}

// 설치 시작(설치전 7장 + 차량이상유무 8종 충족) 시 보내는 카드. 완료 카드와 같은 채팅방.
// inspectors: 그날 이 운수사를 맡은 검수자 — 공용방과 함께 개인방에도 보낸다.
export async function sendStartCard(d: {
  operator: string;
  plate: string;
  route?: string;
  team?: string;
  checkNote?: string; // 차량이상 비고 (records.check_note)
  extraNote?: string; // 특이사항 (records.extra_note)
  startedAt?: string; // 설치 시작 시각(ISO) — 카드에 "시작시간 HH:MM" 표기
  inspectors?: string[]; // 담당 검수자 (개인 채팅방 라우팅)
  projectName?: string; // B820이 아닌 프로젝트면 카드 제목에 표기
  slug?: string; // 프로젝트 — 검수자 설정(app_settings.inspectors) 조회용 (요청 밖 호출 대비)
}): Promise<void> {
  const url = process.env.TEAMS_COMPLETE_WEBHOOK_URL;
  if (!url) return;

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              text: d.projectName ? `🚧 ${d.projectName} 설치 시작` : "🚧 설치 시작",
              wrap: true,
            },
            {
              type: "TextBlock",
              size: "Medium",
              weight: "Bolder",
              text: `${d.operator} ${d.plate}`.trim(),
              spacing: "None",
              wrap: true,
            },
            ...(d.team
              ? [
                  {
                    type: "TextBlock",
                    text: `설치팀 ${d.team}`,
                    weight: "Bolder",
                    color: "Accent",
                    spacing: "None",
                    wrap: true,
                  },
                ]
              : []),
            ...(d.route
              ? [
                  {
                    type: "TextBlock",
                    text: `노선 ${d.route}`,
                    isSubtle: true,
                    spacing: "None",
                    wrap: true,
                  },
                ]
              : []),
            ...(d.startedAt
              ? [
                  {
                    type: "TextBlock",
                    text: `⏱ 시작시간 ${kstHM(d.startedAt)}`,
                    weight: "Bolder",
                    spacing: "Small",
                    wrap: true,
                  },
                ]
              : []),
            ...noteBlocks(d),
          ],
        },
      },
    ],
  };

  await postToRooms(url, card, "시작카드", d.inspectors, d.slug);
}

// 현장에서 "관리자 호출" 버튼을 눌렀을 때 보내는 카드.
// 웹후크: TEAMS_ADMIN_CALL_WEBHOOK_URL (진행현황·설치완료와 또 다른 채팅방).
// 미설정 시 throw — 호출이 목적이므로 조용히 생략하면 안 되고 사용자에게 실패를 알려야 함.
export async function sendAdminCallCard(d: {
  team: string;
  plate: string;
  operator?: string;
  route?: string;
  reason: string;
  memo?: string;
}): Promise<void> {
  const url = process.env.TEAMS_ADMIN_CALL_WEBHOOK_URL;
  if (!url) {
    throw new Error(
      "관리자 호출 웹후크가 설정되지 않았습니다. 관리자에게 문의하세요. (TEAMS_ADMIN_CALL_WEBHOOK_URL)",
    );
  }

  const calledAt = kstStamp();

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              color: "Attention",
              text: "🚨 관리자 호출",
              wrap: true,
            },
            {
              type: "TextBlock",
              size: "Medium",
              weight: "Bolder",
              color: "Accent",
              text: `설치팀 ${d.team}`,
              spacing: "None",
              wrap: true,
            },
            {
              type: "FactSet",
              facts: [
                { title: "차량번호", value: d.plate },
                ...(d.operator ? [{ title: "운수사", value: d.operator }] : []),
                ...(d.route ? [{ title: "노선", value: d.route }] : []),
                { title: "호출 사유", value: d.reason },
                { title: "호출 시각", value: calledAt },
              ],
            },
            ...(d.memo
              ? [
                  {
                    type: "TextBlock",
                    text: `📝 ${d.memo}`,
                    isSubtle: true,
                    wrap: true,
                  },
                ]
              : []),
          ],
        },
      },
    ],
  };

  await post(url, card, "호출카드");
}

// 안전관리 서약서 서명 링크 — 서약서를 만들면 설치 카드 방(TEAMS_COMPLETE_WEBHOOK_URL, 전용 방이 있으면 그 방)으로.
// 작업자가 카드의 버튼을 눌러 바로 서명 화면을 연다. 기능 선택 pledgeTeams가 켜진 프로젝트만(호출부에서 판정).
export async function sendPledgeLinkCard(d: {
  projectName?: string;
  manager: string;
  operator?: string | null;
  location?: string | null;
  installDate?: string | null;
  startTime?: string | null;
  quantity?: string | null;
  beforeUrl: string;
  afterUrl: string;
}): Promise<void> {
  const url = process.env.TEAMS_COMPLETE_WEBHOOK_URL;
  if (!url) throw new Error("설치 카드 웹후크(TEAMS_COMPLETE_WEBHOOK_URL)가 설정되지 않았습니다.");
  const facts = [
    ["설치일자", d.installDate],
    ["운수사", d.operator],
    ["장소", d.location],
    ["작업 시작", d.startTime],
    ["수량", d.quantity],
    ["안전관리자", d.manager],
  ]
    .filter(([, v]) => v)
    .map(([title, value]) => ({ title: title as string, value: value as string }));
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", text: "안전관리 서약서 서명 요청", wrap: true },
            {
              type: "TextBlock",
              text: `${d.projectName ? `${d.projectName} · ` : ""}작업 전에 아래 버튼으로 서명해 주세요.`,
              isSubtle: true,
              spacing: "None",
              wrap: true,
            },
            { type: "FactSet", facts },
          ],
          actions: [
            { type: "Action.OpenUrl", title: "설치 전 서명하기", url: d.beforeUrl },
            { type: "Action.OpenUrl", title: "설치 후 서명하기", url: d.afterUrl },
          ],
        },
      },
    ],
  };
  await post(url, card, "서약서 링크");
}

// 설치 완료(사진 13장 업로드) 시 별도 채팅방으로 보내는 카드.
// 웹후크: TEAMS_COMPLETE_WEBHOOK_URL (진행현황 카드와 다른 채팅방). 미설정 시 조용히 건너뜀.
// photos: 공개 HTTPS 절대 URL(앱 /api/photo/...) — Teams가 직접 받아 렌더링(데이터URI 미지원).
export async function sendCompletionCard(d: {
  operator: string;
  plate: string;
  route?: string;
  team?: string;
  checkNote?: string; // 차량이상 비고 (records.check_note)
  extraNote?: string; // 특이사항 (records.extra_note)
  startedAt?: string | null; // 설치 시작 시각(ISO) — 있으면 소요시간 계산
  completedAt?: string; // 설치 종료 시각(ISO) — "종료시간 HH:MM" 표기
  photos?: { url: string; label: string }[];
  inspectors?: string[]; // 담당 검수자 (개인 채팅방 라우팅)
  projectName?: string; // B820이 아닌 프로젝트면 카드 제목에 표기
  slug?: string; // 프로젝트 — 검수자 설정(app_settings.inspectors) 조회용 (요청 밖 호출 대비)
}): Promise<void> {
  const url = process.env.TEAMS_COMPLETE_WEBHOOK_URL;
  if (!url) return; // 웹후크 미설정 → 발송 생략

  // 종료시간 + 소요시간(시작 시각이 있을 때만) — "⏱ 종료시간 14:05 · 소요시간 01시간23분"
  const timeText = d.completedAt
    ? `⏱ 종료시간 ${kstHM(d.completedAt)}${
        d.startedAt
          ? ` · 소요시간 ${elapsedLabel(d.startedAt, d.completedAt)}`
          : ""
      }`
    : "";

  const photos = d.photos ?? [];
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              text: d.projectName ? `✅ ${d.projectName} 설치 완료` : "✅ 설치 완료",
              wrap: true,
            },
            {
              type: "TextBlock",
              size: "Medium",
              weight: "Bolder",
              text: `${d.operator} ${d.plate}`.trim(),
              spacing: "None",
              wrap: true,
            },
            ...(d.team
              ? [
                  {
                    type: "TextBlock",
                    text: `설치팀 ${d.team}`,
                    weight: "Bolder",
                    color: "Accent",
                    spacing: "None",
                    wrap: true,
                  },
                ]
              : []),
            ...(d.route
              ? [
                  {
                    type: "TextBlock",
                    text: `노선 ${d.route}`,
                    isSubtle: true,
                    spacing: "None",
                    wrap: true,
                  },
                ]
              : []),
            ...(timeText
              ? [
                  {
                    type: "TextBlock",
                    text: timeText,
                    weight: "Bolder",
                    spacing: "Small",
                    wrap: true,
                  },
                ]
              : []),
            ...noteBlocks(d),
            ...(photos.length
              ? [
                  {
                    type: "TextBlock",
                    text: `사진 ${photos.length}장`,
                    isSubtle: true,
                    spacing: "Small",
                    wrap: true,
                  },
                  {
                    type: "ImageSet",
                    imageSize: "medium",
                    images: photos.map((p) => ({
                      type: "Image",
                      url: p.url,
                      altText: p.label,
                    })),
                  },
                ]
              : []),
          ],
        },
      },
    ],
  };

  await postToRooms(url, card, "완료카드", d.inspectors, d.slug);
}

export interface ConsultationCardData {
  operator: string; // 1. 운수사
  date: string; // 설치 일정 (YYYY-MM-DD)
  count: number; // 2. 설치 대수
  routes?: string; // 그날 설치 노선별 대수 (예: "M6628 3대 · 9500 2대")
  values: Record<string, string | undefined>; // 양식 항목 키(컬럼명) → 값 (미입력은 undefined)
}

// 운수사 협의사항 카드 — 대시보드 '운수사 협의사항' 폼에서 전송.
// 항목·순서·소제목·표기는 프로젝트 양식(lib/consultation-form.ts, app_settings.consult_form)을 따른다.
// 웹후크: TEAMS_COMPLETE_WEBHOOK_URL (설치완료 사진과 같은 채팅방) + 검수자 4명 개인방 전체.
// 사용자가 명시적으로 보내는 것이므로 미설정 시 throw해 실패를 알린다.
export async function sendConsultationCard(
  d: ConsultationCardData,
  fields: ConsultField[],
): Promise<void> {
  const url = process.env.TEAMS_COMPLETE_WEBHOOK_URL;
  if (!url) {
    throw new Error(
      "협의사항 웹후크가 설정되지 않았습니다. 관리자에게 문의하세요. (TEAMS_COMPLETE_WEBHOOK_URL)",
    );
  }

  // 미입력 항목은 "-" 표기 — 아직 협의되지 않은 항목이 카드에서 바로 보이게.
  const v = (s?: string) => s?.trim() || "-";
  const dateDot = d.date.replace(/-/g, ".");

  const body: unknown[] = [
    {
      type: "TextBlock",
      size: "Large",
      weight: "Bolder",
      text: `📋 [${dateDot} 설치 일정] 운수사 협의사항`,
      wrap: true,
    },
    {
      type: "TextBlock",
      size: "Medium",
      weight: "Bolder",
      color: "Accent",
      text: `${d.operator} · ${d.count}대`,
      spacing: "None",
      wrap: true,
    },
  ];
  // 연속된 항목은 FactSet 하나로 묶고, 소제목·특이사항(여러 줄)에서 끊는다
  let facts: { title: string; value: string }[] = [
    { title: "운수사", value: d.operator },
    { title: "설치 대수", value: `${d.count}대` },
    { title: "설치 노선", value: v(d.routes) },
  ];
  let first = true;
  const flush = () => {
    if (facts.length === 0) return;
    body.push({ type: "FactSet", ...(first ? {} : { spacing: "Small" }), facts });
    facts = [];
    first = false;
  };
  for (const f of fields) {
    if (!f.enabled) continue;
    const val = d.values[f.key];
    if (f.type === "heading") {
      flush();
      body.push({ type: "TextBlock", weight: "Bolder", text: `○ ${f.label}`, spacing: "Medium", wrap: true });
      continue;
    }
    if (!childVisible(f.key, fields, d.values)) continue; // 예: 동시출발 '해당없음'이면 사전출발 차량번호 줄 제외
    if (f.type === "textarea") {
      flush();
      const lines = val?.trim() ? val.trim().split(/\r?\n/).map(noteBullet).filter(Boolean) : ["- 없음"];
      body.push({ type: "TextBlock", text: lines.join("\n"), spacing: "None", wrap: true });
      first = false;
      continue;
    }
    const meta = CONSULT_META[f.key];
    if (meta?.hideEmpty && !val?.trim()) continue; // 예: 변동사항은 적었을 때만
    facts.push({
      title: consultTitle(f),
      value: val?.trim() && meta?.suffix ? `${val.trim()} ${meta.suffix}` : v(val),
    });
  }
  flush();

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body,
        },
      },
    ],
  };

  // 협의사항은 건수가 적고 전원이 알아야 할 내용이라 검수자 4명 방 모두에 함께 보낸다
  // (설치시작·완료 카드처럼 담당자에게만 보내지 않음).
  await postToRooms(url, card, "협의사항카드", await inspectorNames());
}

// 설치계획 보고 카드 — 대시보드 '설치계획 보고' 버튼. 채팅방별로 내용이 다르다:
//   시작보고 채팅방(TEAMS_WEBHOOK_URL): 설치계획 보고 — 운수사 대수·집합시간·설치 장소 (휴차·노선 없음)
//   협의사항 채팅방(TEAMS_COMPLETE_WEBHOOK_URL): 집합시간 및 특이사항 공지 — + 휴차·도착시간·협조확인·설치위치·특이사항
// 모양은 보고용 이미지와 같은 Sheet(lib/report-sheet.ts planSheet).
// 방별 성공/실패를 돌려준다 — 한 방만 실패했을 때 재시도가 성공한 방에
// 같은 카드를 또 보내지 않도록, 호출부가 실패한 방에만 다시 보낼 수 있게 한다.
export type PlanReportRoom = "start" | "consult";
export async function sendPlanReportCard(
  d: PlanSheetInput & { projectLabel?: string },
  rooms: PlanReportRoom[] = ["start", "consult"],
): Promise<{ sent: PlanReportRoom[]; errors: string[] }> {
  const startUrl = process.env.TEAMS_WEBHOOK_URL;
  const consultUrl = process.env.TEAMS_COMPLETE_WEBHOOK_URL;
  const startCard = sheetToCard(planSheet(d, "start", d.projectLabel));
  const consultCard = sheetToCard(planSheet(d, "consult", d.projectLabel));

  const allTargets: {
    room: PlanReportRoom;
    name: string;
    url: string | undefined;
    card: unknown;
  }[] = [
    { room: "start", name: "시작보고 채팅방", url: startUrl, card: startCard },
    {
      room: "consult",
      name: "협의사항 채팅방",
      url: consultUrl,
      card: consultCard,
    },
  ];
  const targets = allTargets.filter((t) => rooms.includes(t.room));

  const sent: PlanReportRoom[] = [];
  const errors: string[] = [];
  for (const t of targets) {
    if (!t.url) {
      errors.push(
        `${t.name} 웹후크가 설정되지 않았습니다. (${
          t.room === "start"
            ? "TEAMS_WEBHOOK_URL"
            : "TEAMS_COMPLETE_WEBHOOK_URL"
        })`,
      );
      continue;
    }
    try {
      await post(t.url, t.card, `설치계획(${t.name})`);
      sent.push(t.room);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : `${t.name} 전송 실패`);
    }
  }
  return { sent, errors };
}

// 배차표 '모뎀불량' 저장 시 보내는 알림 카드.
// 웹후크: TEAMS_ADMIN_CALL_WEBHOOK_URL — 관리자 호출과 같은 방에만 보낸다
// (진행현황 공유방에는 보내지 않는다). 금일완료 리포트에도 넣지 않는다.
export async function sendModemDefectCard(d: {
  kind: string; // 현장교체 | 증차 | 예비품불량
  operator: string;
  plate: string;
  beforeSn?: string;
  afterSn?: string;
}): Promise<void> {
  const url = process.env.TEAMS_ADMIN_CALL_WEBHOOK_URL;
  if (!url)
    throw new Error(
      "관리자 호출 웹후크가 설정되지 않았습니다. (TEAMS_ADMIN_CALL_WEBHOOK_URL)",
    );

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Large",
              weight: "Bolder",
              text: isNewModem(d.kind) ? "📶 LTE 모뎀 설치(증차)" : "📶 LTE 모뎀 교체",
              wrap: true,
            },
            {
              type: "FactSet",
              facts: [
                { title: "구분", value: d.kind },
                { title: "운수사", value: d.operator || "-" },
                { title: "차량번호", value: d.plate },
                // 증차는 떼어낸 모뎀이 없으니 '교체 전'을 빼고 '설치 모뎀'만 적는다
                ...(isNewModem(d.kind)
                  ? []
                  : [{ title: "교체 전 모뎀", value: d.beforeSn || "-" }]),
                {
                  title: isNewModem(d.kind) ? "설치 모뎀" : "교체 후 모뎀",
                  value: d.afterSn || "-",
                },
              ],
            },
          ],
        },
      },
    ],
  };

  await post(url, card, "모뎀교체");
}

// 양도양수 체크리스트·OS업데이트 적용차량 — 차량 1대 완료 체크마다 보내는 카드.
// 방 = 프로젝트 설정 웹훅(app_settings.handover_webhook) → 없으면 관리자 호출방(TEAMS_ADMIN_CALL_WEBHOOK_URL).
// 완료 차량·작업자와 함께 그 센터의 완료/잔여/진척율(OS업데이트는 시내/마을버스별도), 프로젝트 전체 완료/잔여/진척율을 적는다.
// 해제·메모 변경은 보내지 않는다. 미설정이면 조용히 건너뛴다(체크 자체는 성공이어야 하므로).
export interface HandoverProgress {
  label: string; // "강남센터" | "전체" | "시내버스"
  total: number;
  done: number;
}
export async function sendHandoverDoneCard(d: {
  projectName: string;
  kindLabel?: string; // 기본 "양도양수"
  webhook?: string | null; // 프로젝트 전용 웹훅
  plate: string;
  operator: string;
  operatorLabel?: string; // "영업소"(기본) | "운수사"
  route: string;
  busType?: string | null; // OS업데이트: "시내버스"/"마을버스"
  model?: string | null; // OS업데이트: 기종
  worker: string;
  note?: string | null;
  center: HandoverProgress;
  byType?: HandoverProgress[]; // 센터 안 구분별(시내/마을) 진척
  overall?: HandoverProgress; // 프로젝트 전체 — 센터 전용 방(OS업데이트)엔 다른 센터 수치가 필요 없어 생략
}): Promise<void> {
  const url = d.webhook || process.env.TEAMS_ADMIN_CALL_WEBHOOK_URL;
  if (!url) return;
  const doneAt = kstStamp();
  const pct = (p: HandoverProgress) => (p.total ? Math.round((p.done / p.total) * 100) : 0);
  const line = (p: HandoverProgress) => `완료 ${p.done} / ${p.total}대 · 잔여 ${p.total - p.done}대 · 진척율 ${pct(p)}%`;
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", size: "Large", weight: "Bolder", color: "Good", text: `✅ ${d.kindLabel ?? "양도양수"} 완료 — ${d.projectName}`, wrap: true },
            { type: "TextBlock", size: "Medium", weight: "Bolder", color: "Accent", text: `${d.center.label} · ${d.worker}`, spacing: "None", wrap: true },
            {
              type: "FactSet",
              facts: [
                { title: "차량번호", value: d.plate },
                ...(d.busType ? [{ title: "구분", value: d.model ? `${d.busType} · ${d.model}` : d.busType }] : []),
                { title: d.operatorLabel ?? "영업소", value: d.operator },
                { title: "노선", value: d.route },
                { title: "완료 시각", value: doneAt },
                ...(d.note ? [{ title: "메모", value: d.note }] : []),
              ],
            },
            { type: "TextBlock", weight: "Bolder", text: `📊 ${d.center.label}: ${line(d.center)}`, wrap: true },
            ...(d.byType ?? []).map((p) => ({ type: "TextBlock", text: `${p.label}: ${line(p)}`, spacing: "None", wrap: true })),
            ...(d.overall ? [{ type: "TextBlock", text: `전체: ${line(d.overall)}`, isSubtle: true, spacing: "None", wrap: true }] : []),
          ],
        },
      },
    ],
  };
  await post(url, card, `${d.kindLabel ?? "양도양수"} 완료`);
}

// 주간 진척율 카드 — 매주 수요일 크론(app/api/handover/cron)이 센터마다 그 센터 채팅방으로. 종료일까지.
export interface WeeklyProgress {
  label: string;
  total: number;
  done: number;
  week: number; // 최근 7일 완료
}
export async function sendWeeklyProgressCard(d: {
  webhook: string;
  projectName: string;
  kindLabel: string; // "OS업데이트 적용" 등
  center: WeeklyProgress;
  byType: WeeklyProgress[]; // 시내/마을(없으면 [])
  overall?: WeeklyProgress; // 프로젝트 전체 — 센터 전용 방엔 생략(각 센터는 자기 진척만)
  until: string; // 종료일 YYYY-MM-DD
  daysLeft: number;
}): Promise<void> {
  const pct = (p: WeeklyProgress) => (p.total ? Math.round((p.done / p.total) * 100) : 0);
  const line = (p: WeeklyProgress) => `완료 ${p.done} / ${p.total}대 · 잔여 ${p.total - p.done}대 · 진척율 ${pct(p)}% (이번 주 +${p.week})`;
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", size: "Large", weight: "Bolder", color: "Accent", text: `📊 ${d.kindLabel} 주간 진척율 — ${d.center.label}`, wrap: true },
            { type: "TextBlock", text: `${d.projectName} · ${kstStamp()} · 종료 ${d.until} (D-${d.daysLeft})`, isSubtle: true, spacing: "None", wrap: true },
            { type: "TextBlock", size: "ExtraLarge", weight: "Bolder", color: pct(d.center) === 100 ? "Good" : "Default", text: `${pct(d.center)}%`, spacing: "Medium" },
            { type: "TextBlock", weight: "Bolder", text: `${d.center.label}: ${line(d.center)}`, spacing: "None", wrap: true },
            ...d.byType.map((p) => ({ type: "TextBlock", text: `${p.label}: ${line(p)}`, spacing: "None", wrap: true })),
            ...(d.overall ? [{ type: "TextBlock", text: `전체: ${line(d.overall)}`, isSubtle: true, spacing: "Small", wrap: true }] : []),
          ],
        },
      },
    ],
  };
  await post(d.webhook, card, `${d.kindLabel} 주간 진척율 ${d.center.label}`);
}

// 주간 전체 취합 카드 — 관리자 호출방(TEAMS_ADMIN_CALL_WEBHOOK_URL)에만. 전체 → 시내/마을 → 센터마다(센터 줄 + 그 센터의 시내/마을 줄).
export async function sendWeeklySummaryCard(d: {
  projectName: string;
  kindLabel: string;
  overall: WeeklyProgress;
  centers: (WeeklyProgress & { byType: WeeklyProgress[] })[];
  byType: WeeklyProgress[];
  until: string;
  daysLeft: number;
}): Promise<void> {
  const url = process.env.TEAMS_ADMIN_CALL_WEBHOOK_URL;
  if (!url) return;
  const pct = (p: WeeklyProgress) => (p.total ? Math.round((p.done / p.total) * 100) : 0);
  const line = (p: WeeklyProgress) => `완료 ${p.done} / ${p.total}대 · 잔여 ${p.total - p.done}대 · ${pct(p)}% (이번 주 +${p.week})`;
  const typeLine = (xs: WeeklyProgress[]) => xs.map((p) => `${p.label} ${p.done}/${p.total} · ${pct(p)}%`).join("  |  ");
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", size: "Large", weight: "Bolder", color: "Accent", text: `📊 ${d.kindLabel} 주간 진척율 — 전체 취합`, wrap: true },
            { type: "TextBlock", text: `${d.projectName} · ${kstStamp()} · 종료 ${d.until} (D-${d.daysLeft})`, isSubtle: true, spacing: "None", wrap: true },
            { type: "TextBlock", size: "ExtraLarge", weight: "Bolder", color: pct(d.overall) === 100 ? "Good" : "Default", text: `${pct(d.overall)}%`, spacing: "Medium" },
            { type: "TextBlock", weight: "Bolder", text: `전체: ${line(d.overall)}`, spacing: "None", wrap: true },
            ...d.byType.map((p) => ({ type: "TextBlock", text: `${p.label}: ${line(p)}`, spacing: "None", wrap: true })),
            { type: "TextBlock", weight: "Bolder", text: "📍 센터별", spacing: "Medium" },
            ...d.centers.flatMap((c) => [
              { type: "TextBlock", weight: "Bolder", text: `${c.label}: ${line(c)}`, spacing: "Small", wrap: true },
              ...(c.byType.length ? [{ type: "TextBlock", text: typeLine(c.byType), isSubtle: true, size: "Small", spacing: "None", wrap: true }] : []),
            ]),
          ],
        },
      },
    ],
  };
  await post(url, card, `${d.kindLabel} 주간 전체 취합`);
}

// OS업데이트 적용 검증 카드 — 파일 4종(장애목록·B710·B700·B800) 중 하나를 올릴 때마다 저장된 파일 전부 + 웹 체크로 대조한 결과.
//   센터 카드(그 센터 수치만) → 그 센터 채팅방 / 전체 취합 카드(전체 + 센터별) → 관리자 호출방(env)에만.
export interface OsVerifyStat {
  label: string;
  total: number;
  web: number; // 체크리스트 완료
  asset: number; // 자산등록(장애목록)
  os: number; // OS 버전 충족
  all: number; // 셋 다
  mismatch: number; // 웹 완료 · OS 정상 · 자산등록 안 됨
}
export interface OsMismatch {
  center: string;
  operator: string;
  plate: string;
}
interface OsVerifyBase {
  projectName: string;
  worker: string;
  files: string[]; // 저장된 파일 상태 "장애목록 ✓ 10/26 12:40 (33대 중 충족 4)" / "B710 ✗ 없음"
  basis?: string; // 검증 기간·기준 시각 "10/20 ~ 10/28 14:00 기준 파일" (발송 때 입력, 없으면 줄 생략)
}
const OS_VERIFY_RULE = "기준: 웹 체크리스트 완료 · 자산등록(장애목록 처리내용에 OS 적용·업데이트, 접수·처리유형 무관) · OS버전(B710 32/32, B700 40·39, B800 19·19). 차량별 목록은 앱 🔎 → 엑셀.";
const osVerifyPct = (s: OsVerifyStat) => (s.total ? Math.round((s.all / s.total) * 100) : 0);
const osVerifyLine = (s: OsVerifyStat) => `전부완료 ${s.all} / ${s.total}대 (${osVerifyPct(s)}%) · 미완료 ${s.total - s.all}대 · 웹 ${s.web} · 자산 ${s.asset} · OS ${s.os}`;
const MISMATCH_MAX = 60;
/** 자산등록 누락(웹 완료·OS 정상) 목록 — 운수사별 "운수사: 차량, 차량" 줄. 많으면 잘라서 '외 n대' */
function mismatchBlocks(xs: OsMismatch[], withCenter: boolean): unknown[] {
  if (!xs.length) return [{ type: "TextBlock", color: "Good", text: "✅ 자산등록 누락(웹 완료·OS 정상) 차량 없음", spacing: "Medium", wrap: true }];
  const shown = xs.slice(0, MISMATCH_MAX);
  const groups = new Map<string, string[]>();
  for (const m of shown) {
    const k = withCenter ? `${m.center} · ${m.operator}` : m.operator;
    groups.set(k, [...(groups.get(k) ?? []), m.plate]);
  }
  return [
    { type: "TextBlock", weight: "Bolder", color: "Attention", text: `⚠️ 자산등록 누락(웹 완료·OS 정상) ${xs.length}대`, spacing: "Medium", wrap: true },
    ...[...groups.entries()].map(([k, plates]) => ({ type: "TextBlock", text: `${k}: ${plates.join(", ")}`, spacing: "None", wrap: true })),
    ...(xs.length > MISMATCH_MAX ? [{ type: "TextBlock", text: `외 ${xs.length - MISMATCH_MAX}대 — 앱 🔎 → 엑셀`, isSubtle: true, size: "Small", spacing: "None", wrap: true }] : []),
  ];
}
function osVerifyCard(d: OsVerifyBase, title: string, body: unknown[]) {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", size: "Large", weight: "Bolder", color: "Accent", text: title, wrap: true },
            { type: "TextBlock", text: `${d.projectName} · ${d.worker} 검증 발송 · ${kstStamp()}`, isSubtle: true, spacing: "None", wrap: true },
            ...(d.basis ? [{ type: "TextBlock", weight: "Bolder", text: `📅 검증 기준: ${d.basis}`, spacing: "Small", wrap: true }] : []),
            { type: "TextBlock", text: `파일: ${d.files.join("  ·  ")}`, isSubtle: true, size: "Small", spacing: "None", wrap: true },
            ...body,
            { type: "TextBlock", text: OS_VERIFY_RULE, isSubtle: true, size: "Small", wrap: true },
          ],
        },
      },
    ],
  };
}
/** 센터 카드 — 그 센터 수치만, 그 센터 채팅방(webhook)으로 */
export async function sendOsVerifyCenterCard(d: OsVerifyBase & { webhook: string; center: OsVerifyStat; mismatches: OsMismatch[] }): Promise<void> {
  const card = osVerifyCard(d, `🔎 OS업데이트 적용 검증 — ${d.center.label}`, [
    { type: "TextBlock", size: "ExtraLarge", weight: "Bolder", color: osVerifyPct(d.center) === 100 ? "Good" : "Default", text: `${osVerifyPct(d.center)}%`, spacing: "Medium" },
    { type: "TextBlock", weight: "Bolder", text: `${d.center.label}: ${osVerifyLine(d.center)}`, spacing: "None", wrap: true },
    ...mismatchBlocks(d.mismatches, false),
  ]);
  await post(d.webhook, card, `OS업데이트 검증 ${d.center.label}`);
}
/** 전체 취합 카드 — 관리자 호출방(TEAMS_ADMIN_CALL_WEBHOOK_URL)에만 */
export async function sendOsVerifySummaryCard(d: OsVerifyBase & { overall: OsVerifyStat; centers: OsVerifyStat[]; mismatches: OsMismatch[] }): Promise<void> {
  const url = process.env.TEAMS_ADMIN_CALL_WEBHOOK_URL;
  if (!url) return;
  const card = osVerifyCard(d, "🔎 OS업데이트 적용 검증 — 전체 취합", [
    { type: "TextBlock", weight: "Bolder", text: `📊 전체: ${osVerifyLine(d.overall)}`, spacing: "Medium", wrap: true },
    { type: "FactSet", facts: d.centers.map((c) => ({ title: c.label, value: `${osVerifyLine(c)} · 자산누락 ${c.mismatch}` })) },
    ...mismatchBlocks(d.mismatches, true),
  ]);
  await post(url, card, "OS업데이트 검증 전체 취합");
}

// 양도양수 서버 등록 검증 카드 — 차량단말기버전 파일 업로드(검증 버튼) 결과를 관리자 호출방으로.
export interface HandoverVerifyCardData {
  projectName: string;
  kindLabel?: string; // 기본 "양도양수"
  webhook?: string | null; // 프로젝트 전용 웹훅(없으면 관리자 호출방)
  worker: string;
  fileName: string;
  overall: { total: number; ok: number };
  centers: { label: string; total: number; ok: number }[];
  pending: { plate: string; center: string; route: string; reason: string }[]; // 미완료(파일에 없음 또는 단말기 부족)
  doneNotVerified: string[]; // 체크리스트는 완료인데 서버 미등록
}
const GRID_COLS = 3;
/** 미완료 차량을 센터 → 노선별로 묶어 3열 격자(ColumnSet)로. 공동배차(route "A / B")는 각 노선에 모두. 단말기 부족은 * 표시 후 사유 줄. */
function pendingGrid(pending: HandoverVerifyCardData["pending"]): unknown[] {
  const short = (r: string) => r.replace(/\(.*$/, "").trim();
  const byCenter = new Map<string, Map<string, typeof pending>>();
  for (const p of pending) {
    const routes = byCenter.get(p.center) ?? new Map();
    for (const r of p.route.split(" / ")) routes.set(short(r), [...(routes.get(short(r)) ?? []), p]);
    byCenter.set(p.center, routes);
  }
  const out: unknown[] = [];
  for (const [center, routes] of byCenter) {
    const n = new Set([...routes.values()].flat().map((p) => p.plate)).size;
    out.push({ type: "TextBlock", weight: "Bolder", color: "Attention", text: `📍 ${center} 미완료 ${n}대`, spacing: "Medium", wrap: true });
    for (const [route, list] of [...routes.entries()].sort(([a], [b]) => a.localeCompare(b, "ko"))) {
      out.push({ type: "TextBlock", weight: "Bolder", text: `🚌 ${route} (${list.length}대)`, spacing: "Small", wrap: true });
      for (let i = 0; i < list.length; i += GRID_COLS) {
        const row = list.slice(i, i + GRID_COLS);
        out.push({
          type: "ColumnSet",
          spacing: "None",
          columns: Array.from({ length: GRID_COLS }, (_, k) => ({
            type: "Column",
            width: "stretch",
            items: [{ type: "TextBlock", text: row[k] ? `${row[k].plate}${row[k].reason === "파일에 없음" ? "" : "*"}` : " ", spacing: "None", wrap: false }],
          })),
        });
      }
      const partial = list.filter((p) => p.reason !== "파일에 없음");
      if (partial.length) {
        out.push({ type: "TextBlock", text: `* 단말기 부족: ${partial.map((p) => `${p.plate} ${p.reason}`).join(" · ")}`, isSubtle: true, size: "Small", spacing: "None", wrap: true });
      }
    }
  }
  return out;
}
export async function sendHandoverVerifyCard(d: HandoverVerifyCardData): Promise<void> {
  const url = d.webhook || process.env.TEAMS_ADMIN_CALL_WEBHOOK_URL;
  if (!url) return;
  const at = kstStamp();
  const pct = (p: { total: number; ok: number }) => (p.total ? Math.round((p.ok / p.total) * 100) : 0);
  const line = (p: { total: number; ok: number }) => `등록 확인 ${p.ok} / ${p.total}대 · 미완료 ${p.total - p.ok}대 · 진척율 ${pct(p)}%`;
  const MAX = 40;
  const list = (xs: string[]) => (xs.length > MAX ? `${xs.slice(0, MAX).join(", ")} 외 ${xs.length - MAX}대` : xs.join(", "));
  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body: [
            { type: "TextBlock", size: "Large", weight: "Bolder", color: "Accent", text: `🔎 ${d.kindLabel ?? "양도양수"} 서버 등록 검증 — ${d.projectName}`, wrap: true },
            { type: "TextBlock", text: `${d.worker} · ${at} · ${d.fileName}`, isSubtle: true, spacing: "None", wrap: true },
            { type: "TextBlock", weight: "Bolder", text: `📊 전체: ${line(d.overall)}`, wrap: true },
            ...d.centers.map((c) => ({ type: "TextBlock", text: `${c.label}: ${line(c)}`, spacing: "None", wrap: true })),
            {
              type: "TextBlock",
              weight: "Bolder",
              color: d.pending.length ? "Attention" : "Good",
              text: d.pending.length ? `⚠️ 미완료 ${d.pending.length}대` : "✅ 전 차량 서버 등록 확인",
              wrap: true,
            },
            ...pendingGrid(d.pending),
            ...(d.doneNotVerified.length
              ? [{ type: "TextBlock", text: `체크리스트 완료인데 서버 미등록 ${d.doneNotVerified.length}대: ${list(d.doneNotVerified)}`, color: "Attention", wrap: true }]
              : []),
          ],
        },
      },
    ],
  };
  await post(url, card, `${d.kindLabel ?? "양도양수"} 검증`);
}
