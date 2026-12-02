// 외부 시연용 데모 프로젝트에 가상 데이터를 채운다 — 다시 돌리면 기존 데모 데이터를 지우고 '오늘' 기준으로 새로 채운다.
//   가상 운수사 4곳·차량 56대(지난 5일 30대 완료, 오늘 6대: 완료 2·작업 중 2·대기 2, 앞으로 20대)
//   + 예시 사진(드라이브)·오늘 배차표·안전관리 서약서·설치팀·검수자(가짜 이름)
// 실행(회사 서버, ~/B820PJT/selfhost):
//   docker compose exec -e DEMO_PW='<데모 관리자 비밀번호>' web npx tsx scripts/seed-demo.ts demo
// 차량리스트는 실제 업로드 API(BASE_URL, 기본 http://localhost:3000)로 올려 진행현황 양식·계획까지 앱과 똑같이 만든다.
// 안전장치: 프로젝트명에 '데모' 또는 '시연'이 있고, 전용 팀즈 방 설정(teams_room)이 있는 앨범 프로젝트만.
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { createServiceClient } from "../lib/supabase/server";
import { getProject, isDefault } from "../lib/project";
import { deletePhoto, uploadPhoto } from "../lib/gdrive";
import { buildV2Workbook } from "../lib/export/v2-form";
import { serialFromYmd } from "../lib/import/vehicle-columns";
import { AFTER_SLOTS, BEFORE_SLOTS, type SlotDef } from "../lib/slots";
import { workDateString } from "../lib/work-day";
import {
  INSPECTORS_KEY,
  INSTALL_TEAMS_KEY,
  PROJECT_PERIOD_KEY,
  TEAMS_ROOM_KEY,
  TEAM_COMPANIES_KEY,
  setSetting,
  teamLabel,
  type InstallTeam,
} from "../lib/settings";

const slug = process.argv[2] ?? "demo";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const PW = process.env.DEMO_PW ?? "";

const OPS = [
  { name: "가온운수", depot: "가온 차고지", addr: "인천광역시 서구 가정동", routes: ["101", "102"], num: 70 },
  { name: "누리교통", depot: "누리 차고지", addr: "인천광역시 남동구 구월동", routes: ["201", "202"], num: 71 },
  { name: "다온여객", depot: "다온 차고지", addr: "인천광역시 부평구 부평동", routes: ["301", "302"], num: 73 },
  { name: "라온버스", depot: "라온 차고지", addr: "인천광역시 연수구 송도동", routes: ["401", "402"], num: 74 },
];
const MODELS = [
  ["2022", "현대", "일렉시티"],
  ["2023", "현대", "유니버스 수소"],
  ["2021", "현대", "뉴 슈퍼 에어로시티"],
  ["2024", "기아", "그랜버드"],
];
// 설치일(오늘 업무일 기준 일수) → 운수사별 대수. 오늘(0)은 완료 2·작업 중 2·대기 2
const PLAN: [offset: number, counts: Record<string, number>][] = [
  [-8, { 가온운수: 6 }],
  [-7, { 가온운수: 6 }],
  [-6, { 누리교통: 6 }],
  [-3, { 누리교통: 4, 다온여객: 2 }],
  [-1, { 다온여객: 6 }],
  [0, { 다온여객: 2, 라온버스: 4 }],
  [1, { 라온버스: 5 }],
  [2, { 라온버스: 5 }],
  [3, { 가온운수: 2, 누리교통: 4 }],
  [4, { 다온여객: 4 }],
];
const TEAMS: InstallTeam[] = [
  { team: "A팀", name: "김민준", phone: "010-0000-0001", company: "시연설치" },
  { team: "B팀", name: "이서준", phone: "010-0000-0002", company: "시연설치" },
  { team: "C팀", name: "박도윤", phone: "010-0000-0003", company: "시연설치" },
];
// 가짜 검수자 — 전용 팀즈 방 프로젝트는 개인방으로 보내지 않으므로 주소는 쓰이지 않는다
const INSPECTORS = { 정검수: "https://invalid.example/demo-a", 최검수: "https://invalid.example/demo-b" };
const WORKERS = ["홍길동", "김철수", "이영희", "박지훈", "최수빈", "정하늘", "강민서", "윤서연"];
const CHECKS: [string, string][] = [["check_led", "전광판"], ["check_dashboard", "차량계기판"], ["check_cctv", "CCTV"]];

const DAY = 86400000;
const now = new Date();
const W = workDateString(now); // 오늘 업무일
const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const kst = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00+09:00`).toISOString();
const pad = (n: number) => String(n).padStart(2, "0");

type V = { plate: string; op: (typeof OPS)[number]; route: string; date: string; offset: number; model: string[]; no: number };

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<unknown>): Promise<void> {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { for (let x = q.shift(); x !== undefined; x = q.shift()) await fn(x); }));
}

function must<T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return (r.data ?? []) as NonNullable<T>; // 행 없음(null)은 빈 배열로 — maybeSingle 결과는 호출부가 따로 본다
}

async function main() {
  if (!PW) throw new Error("DEMO_PW(데모 프로젝트 관리자 비밀번호)를 -e 로 넘겨주세요.");
  const project = await getProject(slug);
  if (!project || project.kind !== "album" || isDefault(slug)) throw new Error(`앨범 프로젝트가 아님: ${slug}`);
  if (!/데모|시연/.test(project.name)) throw new Error(`프로젝트명에 '데모'·'시연'이 없어 중단: ${project.name}`);
  const root = project.driveFolderId;
  if (!root) throw new Error("드라이브 폴더 없음");
  const sb = createServiceClient(slug);
  const { data: room, error: roomErr } = await sb.from("app_settings").select("value").eq("key", TEAMS_ROOM_KEY).maybeSingle();
  if (roomErr) throw new Error("팀즈 방 조회: " + roomErr.message);
  if (!room) throw new Error("전용 팀즈 방 설정(teams_room)이 없어 중단 — 회사 팀즈 방으로 카드가 나갈 수 있음");
  console.log(`[데모] ${project.name}(${slug}) 오늘 업무일 ${W}`);

  // 1) 기존 데모 데이터 지우기 — 드라이브 사진 파일 → 행. 날짜별 설정(설치시작 보고 잠금 등 "키:YYYY-MM-DD")도 비운다
  const modem = must(await sb.from("modem_defects").select("photo_plate, photo_after, photo_info, photo_back"), "modem_defects");
  const files = [
    ...must(await sb.from("photos").select("storage_path"), "photos").map((r) => r.storage_path),
    ...must(await sb.from("check_photos").select("storage_path"), "check_photos").map((r) => r.storage_path),
    ...modem.flatMap((r) => [r.photo_plate, r.photo_after, r.photo_info, r.photo_back]),
  ].filter((id): id is string => !!id);
  await pool(files, 8, (id) => deletePhoto(id).catch(() => {}));
  const wipe: [string, string][] = [
    ["photos", "id"], ["check_photos", "id"], ["modem_defects", "id"], ["dispatch_times", "id"],
    ["consultations", "id"], ["vocs", "id"], ["records", "plate"], ["pledge_sessions", "id"], // 서명은 FK cascade
  ];
  for (const [t, col] of wipe) must(await sb.from(t).delete().not(col, "is", null), `${t} 삭제`);
  must(await sb.from("app_settings").delete().like("key", "%:20%"), "날짜별 설정 삭제");
  console.log(`  지움: 드라이브 파일 ${files.length}개`);

  // 2) 설정 — 설치팀·검수자·기간
  await setSetting(TEAM_COMPANIES_KEY, JSON.stringify(["시연설치"]), slug);
  await setSetting(INSTALL_TEAMS_KEY, JSON.stringify(TEAMS), slug);
  await setSetting(INSPECTORS_KEY, JSON.stringify(INSPECTORS), slug);
  const period = { start: addDays(W, -10), end: addDays(W, 10) };
  await setSetting(PROJECT_PERIOD_KEY, `${period.start}~${period.end}`, slug);

  // 3) 차량리스트 → 실제 업로드 API
  const seq: Record<string, number> = {};
  const vehicles: V[] = [];
  for (const [offset, counts] of PLAN)
    for (const [opName, n] of Object.entries(counts)) {
      const op = OPS.find((o) => o.name === opName)!;
      for (let i = 0; i < n; i++) {
        const k = (seq[opName] = (seq[opName] ?? 0) + 1);
        vehicles.push({
          plate: `데모${op.num}바${1000 + k * 7}`,
          op,
          route: op.routes[k % 2],
          date: addDays(W, offset),
          offset,
          model: MODELS[(k + op.num) % MODELS.length],
          no: vehicles.length + 1,
        });
      }
    }
  const xlsx = await buildV2Workbook({
    name: project.name,
    period,
    vehicles: vehicles.map((v) => ({
      A: v.no, B: v.op.name, C: v.route, D: v.op.depot, E: v.op.addr, F: v.plate,
      J: "대상", K: serialFromYmd(v.date), N: v.model[0], O: v.model[1], P: v.model[2], Z: "가나전자",
    })),
  });
  const upload = async () => {
    const fd = new FormData();
    fd.set("file", new Blob([new Uint8Array(xlsx)]), "demo.xlsx");
    fd.set("apply", "true");
    fd.set("initial", "true");
    fd.set("slug", slug);
    fd.set("pw", PW);
    const res = await fetch(`${BASE}/p/${slug}/api/import/schedule`, { method: "POST", body: fd });
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`차량리스트 업로드 ${res.status}: ${String(j.error ?? "")}`);
  };
  await upload();
  console.log(`  차량 ${vehicles.length}대 업로드`);

  const today = vehicles.filter((v) => v.offset === 0);
  const done = [...vehicles.filter((v) => v.offset < 0), ...today.slice(0, 2)];
  const working = today.slice(2, 4);

  // 4) 예시 사진·번호판·서명 이미지 (크롬으로 그림)
  const browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 960, height: 720 });
  const slotImg = new Map<string, Buffer>();
  for (const s of BEFORE_SLOTS.concat(AFTER_SLOTS)) slotImg.set(s.slotKey, await shot(page, photoHtml(s.section, s.label)));
  for (const [k, label] of CHECKS) slotImg.set(k, await shot(page, photoHtml("check", label)));
  const plateImg = new Map<string, Buffer>();
  for (const v of done.concat(working)) plateImg.set(v.plate, await shot(page, plateHtml(v.plate)));
  const sigs: string[] = [];
  for (let i = 0; i < 8; i++) sigs.push((await page.evaluate(`(${DRAW_SIGNATURE})(${i})`)) as string);
  await browser.close();

  // 5) 설치 기록 + 사진
  const wStart = Date.parse(kst(W, "12:00")); // 오늘 업무일 시작 — 오늘 기록 시각이 전날 업무일로 넘어가지 않게
  const todayAt = (minAgo: number) => new Date(Math.max(now.getTime() - minAgo * 60000, wStart + (300 - minAgo) * 1000)).toISOString();
  // 발송 지문을 일부러 틀린 값으로 — 시연 중 이 차량을 저장·촬영하면 "수정 재발송"으로 카드가 바로 나간다
  // (시각은 그대로 유지돼 카드의 시작·종료 시각·소요시간이 자연스럽다)
  const RESEND = { start_notified_sig: "seed", complete_notified_sig: "seed" };
  const base = (v: V) => ({
    plate: v.plate, operator: v.op.name, route: v.route, install_date: v.date, year: v.model[0], model: v.model[2],
    team: teamLabel(TEAMS[v.no % TEAMS.length]), custom_slots: [], na_slots: [],
  });
  const putPhotos = async (v: V, slots: SlotDef[], at: string) => {
    const up = (s: SlotDef, i: number) =>
      uploadPhoto({
        plate: v.plate, operator: v.op.name, rootId: root,
        fileName: `${s.section === "before" ? "설치전" : "설치후"}_${v.plate}_${s.label}.jpg`,
        body: s.slotKey === "before_plate" ? plateImg.get(v.plate)! : slotImg.get(s.slotKey)!,
      }).then((id) => ({ plate: v.plate, section: s.section, slot_key: s.slotKey, label: s.label, storage_path: id, sort_order: i, is_custom: false, updated_at: at }));
    const first = await up(slots[0], 0); // 운수사·차량 폴더를 먼저 만든다(동시에 만들면 같은 이름 폴더가 둘 생김)
    const rest = await Promise.all(slots.slice(1).map((s, i) => up(s, i + 1)));
    must(await sb.from("photos").insert([first, ...rest]), "photos 저장");
  };
  // 1단계 차량 이상유무 — 필수 3칸은 사진, 나머지 5칸은 '없음'
  const OPTIONAL_CHECKS = ["check_announce", "check_tacho", "check_clock", "check_routemap", "check_seat"];
  const putChecks = async (v: V, at: string) => {
    const up = ([k, label]: [string, string], i: number) =>
      uploadPhoto({ plate: v.plate, operator: v.op.name, rootId: root, fileName: `이상유무_${v.plate}_${label}.jpg`, body: slotImg.get(k)!, subfolder: `차량이상유무(${v.plate})` })
        .then((id) => ({ plate: v.plate, slot_key: k, label, storage_path: id, sort_order: i, updated_at: at }));
    const first = await up(CHECKS[0], 0); // 하위 폴더를 먼저 만든다
    const rest = await Promise.all(CHECKS.slice(1).map((c, i) => up(c, i + 1)));
    must(await sb.from("check_photos").insert([first, ...rest]), "check_photos 저장");
  };

  for (const v of done) {
    const isToday = v.offset === 0;
    const start = isToday ? todayAt(150 + v.no) : kst(v.date, `21:${pad(10 + (v.no % 40))}`);
    const saved = isToday ? todayAt(40 + v.no) : kst(addDays(v.date, 1), `0${1 + (v.no % 4)}:${pad(10 + (v.no % 45))}`);
    must(await sb.from("records").insert({
      ...base(v), check_na_slots: OPTIONAL_CHECKS, check_note: "이상 없음", extra_note: "없음",
      saved_at: saved, updated_at: saved, start_notified_at: start, complete_notified_at: saved, ...RESEND,
    }), "records 저장");
    await putPhotos(v, BEFORE_SLOTS.concat(AFTER_SLOTS), saved);
    await putChecks(v, start);
    process.stdout.write(".");
  }
  for (const v of working) {
    const t = todayAt(25 + v.no);
    must(await sb.from("records").insert({
      ...base(v), updated_at: t, start_notified_at: t, start_notified_sig: RESEND.start_notified_sig, check_na_slots: OPTIONAL_CHECKS, check_note: "이상 없음",
    }), "records 저장");
    await putPhotos(v, BEFORE_SLOTS, t);
    await putChecks(v, t);
    process.stdout.write("+");
  }
  console.log(`\n  기록: 완료 ${done.length}대·작업 중 ${working.length}대`);

  // 6) 오늘 배차표 — 완료 2대는 검수완료 체크
  must(await sb.from("dispatch_times").insert(today.map((v, i) => ({
    operator: v.op.name, date: W, route: v.route, plate: v.plate, out_time: `04:${pad(20 + i * 8)}`,
    checklist: i < 2, tacho_checked: false, excluded: false,
  }))), "배차표 저장");

  // 7) 안전관리 서약서 — 지난 설치일은 설치 전·후 서명 완료, 오늘은 설치 전만
  const days = [...new Set(vehicles.filter((v) => v.offset <= 0).map((v) => v.date))];
  for (const [di, d] of days.entries()) {
    const v0 = vehicles.find((v) => v.date === d)!;
    const isToday = d === W;
    const { id } = must(await sb.from("pledge_sessions").insert({
      manager_name: "한안전", operator: v0.op.name, location: v0.op.depot, install_date: d, work_content: `${project.name} 설치`,
      quantity: `${vehicles.filter((v) => v.date === d).length}대`, start_time: "20:00", end_time: isToday ? null : "05:00",
      created_at: isToday ? todayAt(200) : kst(d, "19:50"), ended_at: isToday ? null : kst(addDays(d, 1), "05:10"), manager_sig: sigs[7],
    }).select("id").single(), "서약서 세션") as { id: string };
    must(await sb.from("pledge_signatures").insert([0, 1, 2, 3].map((k) => {
      const w = (di * 2 + k) % WORKERS.length;
      return {
        session_id: id, worker_name: WORKERS[w], sig_before: sigs[w % 7], before_at: isToday ? todayAt(190) : kst(d, "19:55"),
        sig_after: isToday ? null : sigs[(w + 3) % 7], after_at: isToday ? null : kst(addDays(d, 1), "05:05"),
      };
    })), "서명 저장");
  }

  await upload(); // 다시 한 번 — 업로드 API가 대시보드 캐시(dashboard 태그)를 비운다
  console.log(`  배차표 ${today.length}대·서약서 ${days.length}건 — 끝`);
}

async function launch(): Promise<Browser> {
  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  return executablePath
    ? puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox"] })
    : puppeteer.launch({ channel: "chrome", headless: true });
}

async function shot(page: Page, html: string): Promise<Buffer> {
  await page.setContent(html);
  return Buffer.from(await page.screenshot({ type: "jpeg", quality: 70 }));
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const SECTION = { before: ["설치 전", "#475569"], after: ["설치 후", "#0f766e"], check: ["차량 이상유무", "#9a3412"] } as const;
const FONT = "font-family:'Noto Sans CJK KR','Malgun Gothic',sans-serif";

function photoHtml(section: keyof typeof SECTION, label: string): string {
  const [sec, color] = SECTION[section];
  return `<html><body style="margin:0;width:960px;height:720px;${FONT};background:linear-gradient(160deg,#1f2937,${color});
    display:flex;align-items:center;justify-content:center;color:#fff"><div style="text-align:center">
    <div style="width:420px;height:250px;margin:0 auto 40px;border-radius:28px;background:#0b1220;border:10px solid #94a3b8;
      box-shadow:0 30px 60px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center">
      <div style="width:300px;height:150px;border-radius:12px;background:linear-gradient(135deg,#38bdf8,#22c55e);opacity:.85"></div></div>
    <div style="font-size:34px;opacity:.8">${sec}</div>
    <div style="font-size:64px;font-weight:800;margin-top:6px">${esc(label)}</div>
    <div style="font-size:26px;margin-top:22px;opacity:.6">시연용 예시 사진</div></div></body></html>`;
}

function plateHtml(plate: string): string {
  const m = /^(\D+)(\d+\D)(\d+)$/.exec(plate) ?? [plate, "", "", plate];
  return `<html><body style="margin:0;width:960px;height:720px;${FONT};background:linear-gradient(180deg,#e5e7eb,#9ca3af);
    display:flex;align-items:center;justify-content:center">
    <div style="background:#fde047;border:8px solid #111;border-radius:18px;padding:30px 50px;color:#111;text-align:center;box-shadow:0 20px 40px rgba(0,0,0,.35)">
    <div style="font-size:52px;font-weight:700">${esc(m[1])} ${esc(m[2])}</div>
    <div style="font-size:150px;font-weight:900;letter-spacing:8px;line-height:1">${esc(m[3])}</div></div></body></html>`;
}

// 브라우저 안에서 실행 — 손글씨 같은 곡선 서명 PNG data URL.
// 문자열로 넘긴다: tsx(esbuild)가 함수 안에 __name() 도우미를 끼워 넣어 브라우저에서 ReferenceError가 난다.
const DRAW_SIGNATURE = `(seed) => {
  const c = document.createElement("canvas");
  c.width = 400; c.height = 160;
  const g = c.getContext("2d");
  let r = seed * 9301 + 49297;
  const rnd = () => (r = (r * 9301 + 49297) % 233280) / 233280;
  g.strokeStyle = "#111"; g.lineWidth = 3.2; g.lineCap = "round";
  g.beginPath();
  let x = 40, y = 90 + rnd() * 20;
  g.moveTo(x, y);
  for (let i = 0; i < 7; i++) {
    const nx = x + 35 + rnd() * 25, ny = 50 + rnd() * 70;
    g.bezierCurveTo(x + 10, y - 60 * rnd(), nx - 10, ny + 60 * rnd(), nx, ny);
    x = nx; y = ny;
  }
  g.stroke();
  return c.toDataURL("image/png");
}`;

main().catch((e) => {
  console.error("[데모] 실패:", e instanceof Error ? e.message : e);
  process.exit(1);
});
