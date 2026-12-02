"use client";

import Icon from "@/components/Icon";
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Project } from "@/lib/project";
import { KIND_LABEL, isChecklist, type ProjectKind } from "@/lib/project-kind";
import { DEFAULT_SLOT_CONFIG, toSlotConfigJson, validateSlotConfig, type SlotConfigJson } from "@/lib/slots";
import { SlotEditor } from "@/components/SlotConfigManager";
import { PledgeTemplateEditor } from "@/components/PledgeTemplateManager";
import RawDataGuide from "@/components/RawDataGuide";
import DonePopup from "@/components/DonePopup";
import LoadingOverlay from "@/components/LoadingOverlay";
import { DEFAULT_PLEDGE_TEMPLATE, PLEDGE_BASE_NAME, isDefaultPledgeTemplate, validatePledgeTemplate, type PledgeTemplate } from "@/lib/pledge-template";
import { featuresFor, presetCustom, type Preset, type ProjectCustom } from "@/lib/features";
import {
  CARD_COLORS,
  COLOR_KEYS,
  ICON_KEYS,
  PROJECT_ICONS,
  Svg,
  UI,
  type ColorKey,
  type IconKey,
} from "@/components/ProjectIcon";

// 프로젝트 관리 페이지(/projects) 본문 — 런처(마스터) 관리자 쿠키가 있는 상태에서만 렌더된다.
// 위: 추가/수정 폼(미리보기 포함), 아래: 등록된 프로젝트 목록(연필=수정, 휴지통=링크 카드 삭제).
//   앨범 프로젝트: B820과 같은 기능을 이 앱 안에서 쓰는 프로젝트 (자기 DB·드라이브 폴더·관리자 비밀번호)
//   링크 카드  : 다른 앱 주소로 이동하는 바로가기 (예: 공항 현장실사 사진첩)
//   양도양수 체크리스트(handover): 직원 전용 — 차량별 완료 체크(자기 DB, 드라이브 없음, 직원 비밀번호 로그인)
//   단말기 OS업데이트 적용차량(osupdate): handover 와 같은 체크리스트 + 시내/마을버스 구분·OS적용리스트 양식·프로젝트별 팀즈 웹훅
type Kind = ProjectKind;
// 종류 토글(4칸, 좁은 폭)용 짧은 라벨 — 목록·안내문은 KIND_LABEL
const KIND_SHORT: Record<Kind, string> = { album: "앨범", handover: "양도양수", osupdate: "OS업데이트", link: "링크 카드" };

const SLUG_RE = /^[a-z][a-z0-9_]{1,19}$/;
const projectHome = (slug: string) => (slug === "b820" ? "/b820" : `/p/${slug}`);

// 프로젝트 ID 입력 정리 — 소문자화, 허용 밖 문자는 _ 로, 20자 제한
function sanitizeSlug(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+/, "").slice(0, 20);
}

// 프로젝트명으로 ID 제안 — 영문·숫자만 뽑아 소문자로(예: "B900 설치 사진첩" → "b900"),
// 영문이 없으면 p+월일(예: p1001). 사용자가 ID 칸을 직접 건드리기 전까지만 자동으로 채운다.
function suggestSlug(name: string): string {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20);
  if (ascii && /^[a-z]/.test(ascii) && ascii.length >= 2) return ascii;
  if (ascii && /^[0-9]/.test(ascii)) return ("p" + ascii).slice(0, 20);
  const d = new Date();
  return `p${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

const DEFAULT_SLOTS = toSlotConfigJson(DEFAULT_SLOT_CONFIG);
const isDefaultSlots = (c: SlotConfigJson) => JSON.stringify(c) === JSON.stringify(DEFAULT_SLOTS);

// 생성 직후 차량 리스트(로우데이터) 등록 — 새 프로젝트 주소(/p/<slug>/api/…)로 올리면 미들웨어가 그 프로젝트 DB로 보낸다.
// 스키마가 막 노출된 직후라 첫 시도가 실패할 수 있어 짧게 재시도. 파일 자체 문제(읽기 실패)는 재시도하지 않는다.
// 앨범은 /api/import/schedule(전개현황 양식), 체크리스트형(양도양수·OS업데이트)은 /api/handover/import(노선별 차량현황·OS적용리스트).
async function uploadRawData(slug: string, pw: string, file: File, kind: Kind = "album"): Promise<{ total?: number; error?: string }> {
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500));
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("apply", "true");
      form.append("pw", pw);
      form.append("initial", "true");
      form.append("slug", slug);
      const api = isChecklist(kind) ? "handover/import" : "import/schedule";
      const res = await fetch(`/p/${slug}/api/${api}`, { method: "POST", body: form });
      const j = (await res.json().catch(() => ({}))) as { total?: number; error?: string };
      if (res.ok) return { total: Number(j.total ?? 0) };
      last = j.error ?? `HTTP ${res.status}`;
      if (res.status === 400 && /읽을 수 없|파일이 없|일치하지/.test(last)) break;
    } catch (e) {
      last = e instanceof Error ? e.message : "네트워크 오류";
    }
  }
  return { error: last };
}

export default function ProjectAdmin({
  projects,
  driveShared = {},
  periods = {},
  sharedPasswords = {},
  quotaModes = {},
  customs = {},
  teamsRooms = {},
}: {
  projects: Project[];
  driveShared?: Record<string, boolean>; // 앨범 프로젝트 드라이브 폴더 링크 공유 여부
  periods?: Record<string, { start: string; end: string }>; // 앨범 프로젝트 기간 (수정 폼 프리필)
  sharedPasswords?: Record<string, string>; // 협력업체 공용 비밀번호 (수정 폼 프리필, ""=기본값)
  quotaModes?: Record<string, boolean>; // 수량 차감 방식(공항버스형) 켜짐 여부 (수정 폼 프리필)
  customs?: Record<string, ProjectCustom>; // 기능 켜기/끄기 + 맞춤 값 (수정 폼 프리필)
  teamsRooms?: Record<string, string | null>; // 전용 팀즈 방 (null=회사 기본 방, ""=보내지 않음)
}) {
  const router = useRouter();
  const formRef = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Project | null>(null); // 수정 중인 프로젝트 (null=추가 모드)
  const [kind, setKind] = useState<Kind>("album");
  const [slug, setSlug] = useState("");
  const [icon, setIcon] = useState<IconKey>("folder");
  const [color, setColor] = useState<ColorKey>("blue");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [adminPw, setAdminPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [sharedPw, setSharedPw] = useState(""); // 협력업체 공용 비밀번호 (""=기본값 wktks2020!!)
  const [showSharedPw, setShowSharedPw] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false); // ID를 직접 편집했으면 자동 제안 중단
  const [photoSlots, setPhotoSlots] = useState<SlotConfigJson>(DEFAULT_SLOTS); // 새 프로젝트 사진 양식
  const [reportMail, setReportMail] = useState(""); // 완료리포트 메일 수신자 (쉼표·줄바꿈 구분)
  const [period, setPeriod] = useState({ start: "", end: "" }); // 프로젝트 기간 — 빈 양식 전개일정 3행 날짜
  const [quotaMode, setQuotaMode] = useState(false); // 수량 차감 방식(공항버스형)
  const [teamsRoom, setTeamsRoom] = useState<string | null>(null); // 팀즈 발송 방 — null=회사 기본 방, ""=보내지 않음, URL=전용 방
  // 기능 켜기/끄기 + 맞춤 값(lib/features) — 새 프로젝트는 유형(B820형/B830형)을 고르면 기본값이 채워지고 하나씩 바꿀 수 있다
  const [custom, setCustom] = useState<ProjectCustom>(() => presetCustom("b820"));
  const [preset, setPreset] = useState<Preset | "">("b820"); // 마지막으로 고른 유형(직접 바꾸면 "")
  function applyPreset(next: Preset) {
    setPreset(next);
    setCustom(presetCustom(next));
    setQuotaMode(next === "b830");
  }
  const [slotsOpen, setSlotsOpen] = useState(false); // 사진 양식 팝업
  const [slotsError, setSlotsError] = useState("");
  const [pledge, setPledge] = useState<PledgeTemplate>(DEFAULT_PLEDGE_TEMPLATE); // 새 프로젝트 서약서 양식
  const [pledgeOpen, setPledgeOpen] = useState(false);
  const [pledgeError, setPledgeError] = useState("");
  const [rawFile, setRawFile] = useState<File | null>(null); // 차량 리스트(전개현황 엑셀) — 생성 직후 등록
  const [later, setLater] = useState(false); // 차량 리스트는 나중에 대시보드에서 등록
  const [phase, setPhase] = useState<"" | "create" | "upload" | "save" | "delete">(""); // 로딩 오버레이 문구용
  const rawRef = useRef<HTMLInputElement>(null);
  const [shareLink, setShareLink] = useState(true); // 드라이브 폴더를 '링크가 있는 사용자'에게 보기 공유
  const [confirmSlug, setConfirmSlug] = useState(""); // 삭제 확인 대기 중인 프로젝트
  const [confirmText, setConfirmText] = useState(""); // 앨범 삭제 확인용 ID 입력
  const [created, setCreated] = useState<{
    name: string;
    kind: Kind;
    home: string;
    exposed: boolean;
    warning?: string;
    customSlots?: boolean; // 전용 사진 양식을 적용했는지
    customPledge?: boolean; // 전용 서약서 양식을 적용했는지
    reportMail?: number; // 저장된 리포트 수신자 수
    uploaded?: number; // 생성 직후 등록된 차량 수
    uploadError?: string; // 로우데이터 등록 실패 사유
    driveFolder?: string; // 구글드라이브 사진 폴더 링크
    driveShared?: boolean;
  } | null>(null);
  const [donePopup, setDonePopup] = useState(false); // 생성 완료 팝업(애니메이션) — 닫으면 아래 초록 안내 카드만 남는다
  const [deleted, setDeleted] = useState<{ name: string; kind: Project["kind"]; note?: string } | null>(null); // 삭제 완료 팝업

  function resetForm() {
    setEditing(null);
    setKind("album");
    setSlug("");
    setSlugTouched(false);
    setIcon("folder");
    setColor("blue");
    setName("");
    setDescription("");
    setUrl("");
    setAdminPw("");
    setShowPw(false);
    setSharedPw("");
    setShowSharedPw(false);
    setPhotoSlots(DEFAULT_SLOTS);
    setSlotsOpen(false);
    setPledge(DEFAULT_PLEDGE_TEMPLATE);
    setPledgeOpen(false);
    setRawFile(null);
    setLater(false);
    if (rawRef.current) rawRef.current.value = "";
    setReportMail("");
    setPeriod({ start: "", end: "" });
    setQuotaMode(false);
    setTeamsRoom(null);
    setCustom(presetCustom("b820"));
    setPreset("b820");
    setError("");
  }

  function onNameChange(v: string) {
    setName(v);
    if (!editing && kind !== "link" && !slugTouched) setSlug(suggestSlug(v));
  }

  async function call(method: "POST" | "PUT" | "DELETE", body: Record<string, unknown>) {
    if (busy) return null;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/projects", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 401) {
        router.refresh(); // 쿠키 만료 → 로그인 화면으로
        return null;
      }
      if (!res.ok) {
        setError(String(j.error ?? "요청에 실패했습니다."));
        return null;
      }
      router.refresh(); // 서버에서 목록 다시 읽기
      return j;
    } catch {
      setError("네트워크 오류가 발생했습니다.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (editing) {
      const body: Record<string, unknown> = { slug: editing.slug, color };
      // 협력업체 공용 비밀번호 — 바뀌었을 때만 (B820 포함, 비우면 기본값으로)
      if (editing.kind !== "link" && sharedPw.trim() !== (sharedPasswords[editing.slug] ?? "")) body.shared_password = sharedPw.trim();
      if (editing.slug !== "b820") {
        Object.assign(body, { name, description, icon });
        if (editing.kind === "link") body.url = url;
        if (editing.kind !== "link" && adminPw) body.admin_password = adminPw;
        if (editing.kind === "album" && editing.driveFolderId && shareLink !== (driveShared[editing.slug] ?? false)) {
          body.shareLink = shareLink;
        }
        // 기간이 바뀌었을 때만 — 둘 다 비우면 지움, 한쪽만 있으면 보내지 않음(그대로 유지)
        const was = periods[editing.slug];
        if (editing.kind === "album" && (period.start !== (was?.start ?? "") || period.end !== (was?.end ?? ""))) {
          if (period.start && period.end) body.period = period;
          else if (!period.start && !period.end) body.period = "";
        }
        if (editing.kind === "album" && quotaMode !== (quotaModes[editing.slug] ?? false)) body.quota_mode = quotaMode;
        if (editing.kind === "album" && teamsRoom !== (teamsRooms[editing.slug] ?? null)) body.teams_room = teamsRoom;
      // 기능 설정 — B820 포함, 링크 카드 제외. 바뀐 경우에만 보낸다
      if (editing.kind !== "link" && JSON.stringify(custom) !== JSON.stringify(customs[editing.slug] ?? presetCustom("b820"))) body.custom = custom;
      }
      setPhase("save");
      const j = await call("PUT", body);
      setPhase("");
      if (j) {
        resetForm();
        if (j.warning) setError(String(j.warning));
      }
      return;
    }
    const common = { name, description, icon, color };
    if (kind === "album") {
      const newSlug = slug.trim().toLowerCase();
      setPhase("create");
      const j = await call("POST", {
        kind,
        ...common,
        slug: newSlug,
        admin_password: adminPw,
        ...(sharedPw.trim() ? { shared_password: sharedPw.trim() } : {}),
        shareLink,
        ...(isDefaultSlots(photoSlots) ? {} : { photoSlots }),
        ...(isDefaultPledgeTemplate(pledge) ? {} : { pledgeTemplate: pledge }),
        reportMail: mailList,
        ...(period.start && period.end ? { period } : {}),
        custom,
        ...(quotaMode ? { quota_mode: true } : {}),
        ...(teamsRoom !== null ? { teams_room: teamsRoom } : {}),
      });
      if (j) {
        // 로우데이터를 붙였으면 바로 차량 리스트 등록 (API 노출 실패 시엔 건너뛰고 안내만)
        let uploaded: number | undefined;
        let uploadError: string | undefined;
        if (rawFile && j.exposed) {
          setPhase("upload");
          setBusy(true);
          const r = await uploadRawData(newSlug, adminPw, rawFile);
          setBusy(false);
          uploaded = r.total;
          uploadError = r.error;
        } else if (rawFile) {
          uploadError = "DB API 노출이 안 돼 차량 리스트는 등록하지 못했습니다. 노출 설정 후 대시보드 '최초 업로드'로 올려주세요.";
        }
        setCreated({
          name,
          kind,
          home: String(j.home ?? projectHome(newSlug)),
          exposed: !!j.exposed,
          warning: j.warning ? String(j.warning) : undefined,
          customSlots: j.photoSlots === true,
          customPledge: j.pledge === true,
          reportMail: typeof j.reportMail === "number" ? j.reportMail : 0,
          uploaded,
          uploadError,
          driveFolder: j.driveFolder ? String(j.driveFolder) : undefined,
          driveShared: j.driveShared === true,
        });
        setDonePopup(true);
        resetForm();
      }
      setPhase("");
    } else if (isChecklist(kind)) {
      // 체크리스트형(양도양수·OS업데이트) — 드라이브·양식 없음. 직원 비밀번호 필수, 로우데이터는 생성 후 /p/<slug>/api/handover/import 로.
      const newSlug = slug.trim().toLowerCase();
      setPhase("create");
      const j = await call("POST", { kind, ...common, slug: newSlug, admin_password: adminPw, shared_password: sharedPw.trim(), custom });
      if (j) {
        let uploaded: number | undefined;
        let uploadError: string | undefined;
        if (rawFile && j.exposed) {
          setPhase("upload");
          setBusy(true);
          const r = await uploadRawData(newSlug, adminPw, rawFile, kind);
          setBusy(false);
          uploaded = r.total;
          uploadError = r.error;
        } else if (rawFile) {
          uploadError = "DB API 노출이 안 돼 차량 리스트는 등록하지 못했습니다. 노출 설정 후 관리자 '차량 업로드'로 올려주세요.";
        }
        setCreated({
          name,
          kind,
          home: String(j.home ?? projectHome(newSlug)),
          exposed: !!j.exposed,
          warning: j.warning ? String(j.warning) : undefined,
          uploaded,
          uploadError,
        });
        setDonePopup(true);
        resetForm();
      }
      setPhase("");
    } else if (await call("POST", { kind, ...common, url })) {
      resetForm();
    }
  }

  function startEdit(p: Project) {
    setCreated(null);
    setEditing(p);
    setKind(p.kind);
    setSlug(p.slug);
    setSlugTouched(true);
    setIcon(p.icon);
    setColor(p.color);
    setName(p.name);
    setDescription(p.description);
    setUrl(p.url ?? "");
    setAdminPw("");
    setSharedPw(sharedPasswords[p.slug] ?? "");
    setShowSharedPw(false);
    setShareLink(driveShared[p.slug] ?? false);
    setPeriod(periods[p.slug] ?? { start: "", end: "" });
    setQuotaMode(quotaModes[p.slug] ?? false);
    setTeamsRoom(teamsRooms[p.slug] ?? null);
    setCustom(customs[p.slug] ?? presetCustom("b820"));
    setPreset("");
    setConfirmSlug("");
    setError("");
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function remove(p: Project) {
    // 브라우저 confirm 대신 두 번 탭: 첫 탭에서 버튼이 '정말 삭제'로 바뀐다.
    // 앨범 프로젝트는 데이터가 통째로 지워지므로 프로젝트 ID를 입력해야 지워진다.
    if (confirmSlug !== p.slug) {
      setConfirmSlug(p.slug);
      setConfirmText("");
      return;
    }
    const body: Record<string, unknown> = { slug: p.slug };
    if (p.kind !== "link") {
      if (confirmText.trim() !== p.slug) {
        setError("확인을 위해 프로젝트 ID를 똑같이 입력하세요.");
        return;
      }
      body.confirm = confirmText.trim();
    }
    setConfirmSlug("");
    setPhase("delete");
    const j = await call("DELETE", body);
    setPhase("");
    if (!j) return;
    if (editing?.slug === p.slug) resetForm();
    setCreated(null);
    setDeleted({
      name: p.name,
      kind: p.kind,
      note:
        isChecklist(p.kind)
          ? "차량·완료 체크·작업자 명단을 모두 지웠습니다."
          : j.drive === "trashed"
            ? "구글드라이브 폴더는 영구 삭제가 안 돼 휴지통으로 옮겼습니다(30일 안에 복구 가능)."
            : j.drive === "failed"
              ? "구글드라이브 폴더 삭제에는 실패했습니다. 드라이브에서 직접 지워 주세요."
              : j.drive === "deleted"
                ? "차량·기록·사진 데이터와 구글드라이브 폴더를 모두 지웠습니다."
                : undefined,
    });
  }

  async function logout() {
    await fetch("/api/admin/login", { method: "DELETE" }).catch(() => {});
    router.refresh();
  }

  const isB820 = editing?.slug === "b820";
  const mailList = [...new Set(reportMail.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean))];
  const badMail = mailList.filter((s) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
  const halfPeriod = !!period.start !== !!period.end; // 한쪽만 고름
  const badPeriod = halfPeriod || (!!period.start && !!period.end && period.end < period.start);
  const input =
    "w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-base transition-colors focus:border-brand-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-100";
  const canSubmit =
    !busy &&
    (editing
      ? isB820 || (!!name && !badPeriod)
      : kind === "album"
        ? !!name && SLUG_RE.test(slug.trim().toLowerCase()) && adminPw.length >= 4 && badMail.length === 0 && !badPeriod && (!!rawFile || later)
        : isChecklist(kind)
          ? !!name && SLUG_RE.test(slug.trim().toLowerCase()) && adminPw.length >= 4 && sharedPw.trim().length >= 4 && (!!rawFile || later)
          : !!name && !!url);

  return (
    <main className="mx-auto max-w-md px-4 pb-16 pt-6">
      <div className="mb-5 flex items-center justify-between">
        <Link href="/" className="pill">
          ← 프로젝트 선택
        </Link>
        <h1 className="text-lg font-bold tracking-tight text-gray-900">프로젝트 관리</h1>
        <button type="button" onClick={logout} className="pill-muted text-xs">
          로그아웃
        </button>
      </div>

      {/* 로딩 오버레이 — 생성(드라이브·DB)·차량 등록·저장·삭제 중 */}
      {busy && (
        <LoadingOverlay
          label={
            phase === "upload"
              ? "차량 리스트 등록 중…"
              : phase === "delete"
                ? "프로젝트 삭제 중…"
                : phase === "save"
                  ? "저장 중…"
                  : phase === "create" || !editing
                    ? "프로젝트 만드는 중…"
                    : "처리 중…"
          }
          sub={
            phase === "upload"
              ? isChecklist(kind) || (created && isChecklist(created.kind))
                ? "엑셀을 읽어 차량 목록을 등록하고 있어요"
                : "엑셀을 읽어 차량과 설치 일정을 등록하고 있어요"
              : phase === "delete"
                ? "프로젝트 데이터를 지우고 있어요"
                : phase === "create" || (!editing && phase !== "save")
                  ? isChecklist(kind)
                    ? "데이터베이스를 만들고 있어요"
                    : "구글드라이브 폴더와 데이터베이스를 만들고 있어요 (10초 정도)"
                  : undefined
          }
        />
      )}

      {/* 생성 완료 팝업 — 이동 버튼 + 애니메이션. 닫으면 아래 초록 안내 카드가 남는다 */}
      {donePopup && created && isChecklist(created.kind) && (
        <DonePopup
          tone="success"
          title={`${created.name} 체크리스트를 만들었습니다`}
          onClose={() => setDonePopup(false)}
          actions={[
            created.kind === "osupdate"
              ? { label: "차량 업로드(센터 지정) →", href: `${created.home}/admin?tab=${encodeURIComponent("차량 업로드")}`, primary: true }
              : { label: "센터 배정하기 →", href: `${created.home}/admin?tab=${encodeURIComponent("센터 배정")}`, primary: true },
            { label: "작업자 등록", href: `${created.home}/admin?tab=${encodeURIComponent("작업자")}` },
            { label: "프로젝트 홈 열기", href: created.home, tour: "open-home" },
          ]}
        >
          <p>
            {created.uploaded !== undefined
              ? `차량 ${created.uploaded.toLocaleString()}대를 등록했습니다.`
              : created.uploadError
                ? "차량 목록은 등록하지 못했습니다. 관리자 「차량 업로드」로 올려주세요."
                : created.kind === "osupdate"
                  ? "차량 목록은 관리자 「차량 업로드」에서 OS적용리스트 엑셀을 올려 등록합니다(센터명을 적으면 운수사가 한 번에 배정됩니다)."
                  : "차량 목록은 관리자 「차량 업로드」에서 등록합니다."}
          </p>
          <p>관리자(방금 정한 비밀번호)에서 영업소별 담당 센터를 배정하고 작업자(센터·직급·이름)를 등록하면, 직원은 홈에서 이름을 고르고 직원 비밀번호로 들어옵니다.</p>
          {created.kind === "osupdate" && <p>팀즈 카드를 받을 채팅방은 관리자 「팀즈 알림」 탭에 웹훅 주소를 넣어 지정합니다.</p>}
          {created.warning && <p className="text-amber-700">{created.warning}</p>}
        </DonePopup>
      )}
      {donePopup && created && !isChecklist(created.kind) && (
        <DonePopup
          tone="success"
          title={`${created.name} 프로젝트를 만들었습니다`}
          onClose={() => setDonePopup(false)}
          actions={[
            { label: "프로젝트 홈으로 이동 →", href: created.home, primary: true, tour: "open-home" },
            { label: created.uploaded !== undefined ? "대시보드 열기" : "대시보드에서 최초 업로드", href: `${created.home}/dashboard` },
            { label: "여기서 안내 보기", onClick: () => setDonePopup(false) },
          ]}
        >
          <p>
            {created.uploaded !== undefined
              ? `차량 리스트 ${created.uploaded.toLocaleString()}대를 등록했습니다.`
              : created.uploadError
                ? "차량 리스트는 등록하지 못했습니다. 대시보드 최초 업로드로 올려주세요."
                : "차량 리스트는 대시보드 「최초 업로드」로 등록합니다."}
          </p>
          <p>프로젝트 홈에 들어가면 설정 체크리스트 안내가 뜹니다. 오른쪽 위 「링크 복사」로 작업자에게 공유하세요.</p>
          {created.warning && <p className="text-amber-700">{created.warning}</p>}
        </DonePopup>
      )}

      {/* 삭제 완료 팝업 */}
      {deleted && (
        <DonePopup
          tone="delete"
          title={`${deleted.name} 프로젝트를 삭제했습니다`}
          onClose={() => setDeleted(null)}
          actions={[
            { label: "확인", onClick: () => setDeleted(null), primary: true },
            { label: "첫 화면으로", href: "/" },
          ]}
        >
          {deleted.kind !== "link" ? <p>{deleted.note ?? "프로젝트 데이터를 지웠습니다."}</p> : <p>첫 화면의 링크 카드를 지웠습니다.</p>}
          <p>첫 화면 카드 목록에서도 사라졌습니다.</p>
        </DonePopup>
      )}

      {/* 생성 직후 안내 — 체크리스트형(양도양수·OS업데이트) */}
      {created && isChecklist(created.kind) && (
        <section className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 motion-safe:animate-rise">
          <p className="font-bold">
            {created.exposed ? <Icon name="done" />  : <Icon name="warn" /> }
            {created.name} 체크리스트를 만들었습니다
          </p>
          {created.warning && <p className="mt-2 text-xs leading-relaxed text-amber-800">{created.warning}</p>}
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed">
            <li>
              {created.uploaded !== undefined ? (
                <>차량 <b>{created.uploaded.toLocaleString()}대</b>를 등록했습니다. 로우데이터가 바뀌면 관리자 <b>차량 업로드</b>로 다시 올립니다.</>
              ) : created.uploadError ? (
                <span className="text-amber-800">차량 등록 실패: {created.uploadError}</span>
              ) : created.kind === "osupdate" ? (
                <>관리자 → <b>차량 업로드</b>로 OS적용리스트 엑셀을 올립니다(센터명을 적으면 파일의 운수사가 그 센터로 한 번에 배정).</>
              ) : (
                <>관리자 → <b>차량 업로드</b>로 노선별 차량현황 엑셀을 올립니다.</>
              )}
            </li>
            <li>
              관리자 → <b>센터 배정</b>에서 영업소마다 담당 센터를 적습니다(예: 본사 → 강남센터).
              {created.kind === "osupdate" && " 업로드할 때 센터를 지정했으면 건너뜁니다."}
            </li>
            {created.kind === "osupdate" && (
              <li>
                관리자 → <b>팀즈 알림</b>에 완료 카드를 받을 채팅방 웹훅 주소를 넣습니다.
              </li>
            )}
            <li>
              관리자 → <b>작업자</b>에서 센터·직급·이름을 등록합니다. 직원은{" "}
              <a href={created.home} className="font-semibold underline">
                {created.home}
              </a>{" "}
              에서 이름을 고르고 직원 비밀번호로 들어옵니다.
            </li>
          </ol>
          <div className="mt-3 flex gap-2">
            <a href={`${created.home}/admin?tab=${encodeURIComponent("센터 배정")}`} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">
              센터 배정하기 →
            </a>
            <button type="button" onClick={() => setCreated(null)} className="rounded-lg bg-white px-3 py-1.5 text-xs text-emerald-800 ring-1 ring-emerald-200">
              닫기
            </button>
          </div>
        </section>
      )}

      {/* 생성 직후 안내 — 앨범 */}
      {created && !isChecklist(created.kind) && (
        <section className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 motion-safe:animate-rise">
          <p className="font-bold">
            {created.exposed ? <Icon name="done" />  : <Icon name="warn" /> }
            {created.name} 프로젝트를 만들었습니다
          </p>
          {created.warning && <p className="mt-2 text-xs leading-relaxed text-amber-800">{created.warning}</p>}
          {created.driveFolder && (
            <p className="mt-1.5 text-xs leading-relaxed">
              구글드라이브에{" "}
              <a href={created.driveFolder} target="_blank" rel="noreferrer" className="font-semibold underline">
                「{created.name}」 폴더
              </a>
              를 만들었습니다. 사진은 그 안에 운수사/차량번호 폴더로 저장됩니다.
              {created.driveShared ? " 링크가 있는 사용자는 누구나 볼 수 있게 공유했습니다." : " (비공개 — 드라이브 계정 주인만 볼 수 있음)"}
            </p>
          )}
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed">
            <li>
              <a href={created.home} className="font-semibold underline">
                {created.home}
              </a>{" "}
              에서 프로젝트 홈을 엽니다. (첫 화면 카드로도 들어갈 수 있습니다)
            </li>
            <li>
              {created.uploaded !== undefined ? (
                <>
                  차량 리스트 <b>{created.uploaded.toLocaleString()}대</b>를 등록했습니다. 이후 일정이 바뀌면 대시보드{" "}
                  <b>설치일정 변경 업로드</b>로 올립니다.
                </>
              ) : created.uploadError ? (
                <span className="text-amber-800">
                  차량 리스트 등록 실패: {created.uploadError} — 대시보드 <b>최초 업로드</b>로 다시 올려주세요.
                </span>
              ) : (
                <>
                  대시보드 → <b>최초 업로드</b>로 전개현황 엑셀을 올려 차량리스트를 등록합니다. (대시보드에 들어가면 안내 팝업이 뜹니다)
                </>
              )}
            </li>
            <li>
              관리자(방금 정한 비밀번호) → 설치팀을 등록합니다.
              {created.reportMail
                ? ` 완료리포트 메일 수신자 ${created.reportMail}명을 저장했습니다(관리자 '메일 수신자' 탭에서 수정).`
                : " 완료리포트 메일 수신자는 관리자 '메일 수신자' 탭에서 등록해야 발송됩니다."}
              {created.customSlots ? " 사진 양식은 지정한 대로 적용했고, 관리자 '사진 양식' 탭에서 고칠 수 있습니다." : ""}
              {created.customPledge ? " 서약서 양식도 적용했고, 관리자 '서약서 양식' 탭에서 고칠 수 있습니다." : ""}
            </li>
          </ol>
          <div className="mt-3 flex gap-2">
            <a
              href={`${created.home}/dashboard`}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white"
            >
              {created.uploaded !== undefined ? "대시보드 열기 →" : "대시보드에서 최초 업로드 →"}
            </a>
            <button
              type="button"
              onClick={() => setCreated(null)}
              className="rounded-lg bg-white px-3 py-1.5 text-xs text-emerald-800 ring-1 ring-emerald-200"
            >
              닫기
            </button>
          </div>
        </section>
      )}

      {/* 추가/수정 폼 */}
      <section
        ref={formRef}
        className="scroll-mt-4 rounded-3xl bg-white p-4 shadow-sm ring-1 ring-black/5 motion-safe:animate-rise"
      >
        <div className="mb-4 flex items-start gap-4">
          {/* 첫 화면에 보일 모습 미리보기 */}
          <div
            className={`flex h-28 w-28 shrink-0 flex-col items-center justify-center gap-1.5 rounded-2xl p-2 text-center text-white shadow-lg ${CARD_COLORS[color].card}`}
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15">
              <Svg d={PROJECT_ICONS[icon].d} className="h-6 w-6" />
            </span>
            <span className="line-clamp-2 text-[11px] font-bold leading-tight">{name || "프로젝트명"}</span>
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-gray-900">
              {editing ? `${editing.name} 수정` : "새 프로젝트"}
            </h2>
            {!editing && (
              <div data-tour="kind-tabs" className="mt-2 flex rounded-xl bg-gray-100 p-1 text-xs font-semibold">
                {(["album", "handover", "osupdate", "link"] as Kind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKind(k)}
                    title={KIND_LABEL[k]}
                    className={`flex-1 whitespace-nowrap rounded-lg px-1 py-1.5 text-[11px] leading-tight transition-colors ${
                      kind === k ? "bg-white text-blue-700 shadow-sm" : "text-gray-500"
                    }`}
                  >
                    {KIND_SHORT[k]}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-2 text-xs leading-relaxed text-gray-500">
              {editing
                ? isB820
                  ? "B820은 기본 프로젝트라 카드 색만 바꿀 수 있습니다."
                  : "이름·설명·아이콘·색을 바꿉니다. 왼쪽은 첫 화면에 보일 모습입니다."
                : kind === "album"
                  ? "B820 설치 사진첩과 같은 기능을 가진 프로젝트를 이 앱 안에 만듭니다. 데이터·사진 폴더·관리자 비밀번호가 따로 생깁니다."
                  : kind === "handover"
                    ? "직원 전용 양도양수 체크리스트. 영업소별 담당 센터 작업자가 폰에서 차량별 완료를 체크하고 서로 실시간으로 공유합니다(사진·협력업체 없음)."
                    : kind === "osupdate"
                      ? "단말기 OS업데이트 적용 차량 체크리스트. 양도양수와 같은 방식에 시내버스/마을버스 구분이 더해지고, OS적용리스트 엑셀로 업로드·다운로드하며 팀즈 카드는 프로젝트별 채팅방으로 보냅니다."
                      : "별도로 배포된 앱의 주소를 카드로 등록합니다."}
            </p>
          </div>
        </div>

        <div data-tour="look">
        <p className="mb-2 text-xs font-bold text-gray-500"><Icon name="palette" /> 아이콘</p>
        <div className="mb-4 grid grid-cols-5 gap-2">
          {ICON_KEYS.map((k) => {
            const on = icon === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setIcon(k)}
                disabled={isB820}
                aria-label={PROJECT_ICONS[k].label}
                aria-pressed={on}
                className={`flex aspect-square items-center justify-center rounded-xl border-2 transition-all duration-150 disabled:opacity-40 ${
                  on
                    ? `scale-105 border-blue-500 ${PROJECT_ICONS[k].tint}`
                    : "border-transparent bg-gray-100 text-gray-500 active:bg-gray-200"
                }`}
              >
                <Svg d={PROJECT_ICONS[k].d} className="h-6 w-6" />
              </button>
            );
          })}
        </div>

        <p className="mb-2 text-xs font-bold text-gray-500"><Icon name="palette" /> 카드 색상</p>
        <div className="mb-4 flex items-center justify-between px-1">
          {COLOR_KEYS.map((k) => {
            const on = color === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setColor(k)}
                aria-label={CARD_COLORS[k].label}
                aria-pressed={on}
                className={`h-8 w-8 rounded-full transition-transform duration-150 ${CARD_COLORS[k].dot} ${
                  on ? "scale-125 ring-2 ring-gray-800 ring-offset-2" : "active:scale-110"
                }`}
              />
            );
          })}
        </div>
        </div>

        <div className="space-y-2">
          <div data-tour="basic" className="space-y-2">
          {!isB820 && <p className="pt-1 text-xs font-bold text-gray-500"><Icon name="edit" /> 기본 정보</p>}
          {!isB820 && (
            <input
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              maxLength={40}
              placeholder="프로젝트명 (예: B900 설치 사진첩)"
              className={input}
            />
          )}
          {!isB820 && (
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={100}
              placeholder="설명 (선택)"
              className={input}
            />
          )}
          {kind === "album" && !isB820 && (
            <div>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={period.start}
                  onChange={(e) => setPeriod({ ...period, start: e.target.value })}
                  aria-label="프로젝트 시작일"
                  className={input}
                />
                <span className="text-gray-400">~</span>
                <input
                  type="date"
                  value={period.end}
                  min={period.start || undefined}
                  onChange={(e) => setPeriod({ ...period, end: e.target.value })}
                  aria-label="프로젝트 종료일"
                  className={input}
                />
              </div>
              <p className={`mt-1 px-1 text-[11px] ${badPeriod ? "text-red-500" : "text-gray-400"}`}>
                {halfPeriod
                  ? "시작일과 종료일을 모두 고르세요. (둘 다 비우면 기간 없음)"
                  : badPeriod
                    ? "종료일이 시작일보다 빠릅니다."
                    : "프로젝트 기간(시작일~종료일, 선택) — 빈 양식의 전개일정 3행 날짜가 이 기간으로 자동 기입되고, 61일이 넘으면 날짜 열이 그만큼 늘어납니다(최대 366일). 업로드 때는 설치 예정일이 함께 들어갑니다."}
              </p>
              <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={quotaMode}
                    onChange={(e) => setQuotaMode(e.target.checked)}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span className="text-xs text-gray-700">
                    <b>설치 대상 차량 지정 없음 — 수량 차감 방식(공항버스형)</b>
                    <span className="mt-0.5 block text-[11px] text-gray-500">
                      운수사와 날짜별 수량만 정하고 들어오는 차량부터 설치하는 프로젝트. 차량 작업을 시작·완료하면 그 차량의 예정일이 오늘로 자동 재배정되고(오늘 예정이던 미착수 차량과 자리 교환, 없으면 미래 수량 차감), 그날 못 채운 대수는 다음 설치일로 이월됩니다. 계획·시작 보고는 운수사별 대수만 표시합니다.
                    </span>
                  </span>
                </label>
              <div className="mt-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                <label className="text-xs font-bold text-gray-700">
                  팀즈 발송 방
                  <select
                    value={teamsRoom === null ? "env" : teamsRoom === "" ? "off" : "room"}
                    onChange={(e) => setTeamsRoom(e.target.value === "env" ? null : e.target.value === "off" ? "" : "https://")}
                    className={`${input} mt-1`}
                  >
                    <option value="env">회사 기본 방 (B820과 같은 방)</option>
                    <option value="room">이 프로젝트 전용 방</option>
                    <option value="off">보내지 않음 (시연·테스트용)</option>
                  </select>
                </label>
                {teamsRoom !== null && teamsRoom !== "" && (
                  <input
                    value={teamsRoom}
                    onChange={(e) => setTeamsRoom(e.target.value.trim() || "https://")}
                    placeholder="전용 방 웹후크 주소 (https://…)"
                    aria-label="전용 팀즈 방 웹후크 주소"
                    className={`${input} mt-1`}
                  />
                )}
                <p className="mt-1 text-[11px] text-gray-500">
                  전용 방·보내지 않음을 고르면 이 프로젝트의 모든 카드(진행현황·설치 시작/완료·관리자 호출·검수자 개인방)가 그 방으로만 가거나 아무 데도 안 갑니다.
                </p>
              </div>
            </div>
          )}
          </div>
          {/* 기능 선택 — 프로젝트마다 쓸 기능을 켜고 끈다(lib/features). 새 사진첩은 유형을 고르면 기본값이 채워진다 */}
          {kind !== "link" && (
            <div data-tour="features">
              <p className="pt-2 text-xs font-bold text-gray-500"><Icon name="puzzle" /> 기능 선택</p>
              {kind === "album" && !isB820 && (
                <div className="mt-1.5 flex gap-1.5">
                  {(
                    [
                      ["b820", "B820형 사진첩", "인천 시내버스 기본 구성"],
                      ["b830", "B830형 사진첩", "공항버스 구성(배차표 엑셀·수량 차감)"],
                    ] as [Preset, string, string][]
                  ).map(([k, label, note]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => applyPreset(k)}
                      className={`flex-1 rounded-lg border px-2 py-2 text-left text-xs font-semibold ${
                        preset === k ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-200 bg-white text-gray-600"
                      }`}
                    >
                      {label}
                      <span className="mt-0.5 block text-[10px] font-normal text-gray-500">{note}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-1.5 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
                {featuresFor(kind).map((f) => (
                  <label key={f.key} className="flex cursor-pointer items-start gap-2 px-3 py-2">
                    <input
                      type="checkbox"
                      checked={custom.flags[f.key]}
                      onChange={(e) => {
                        setPreset("");
                        setCustom({ ...custom, flags: { ...custom.flags, [f.key]: e.target.checked } });
                      }}
                      className="mt-0.5 h-4 w-4"
                    />
                    <span className="text-xs text-gray-700">
                      <b>{f.label}</b>
                      <span className="mt-0.5 block text-[11px] text-gray-500">{f.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
              {kind === "album" && custom.flags.routeSheet && (
                <div className="mt-2">
                  <p className="px-1 text-[11px] font-semibold text-gray-600">배차표 엑셀 차번 → 차량번호 규칙</p>
                  <textarea
                    value={custom.plateRules}
                    onChange={(e) => {
                      setPreset("");
                      setCustom({ ...custom, plateRules: e.target.value });
                    }}
                    rows={4}
                    placeholder={"회사, 시작~끝, 앞글자, 자릿수\n예) 공항리무진, 18~46, 서울75사11, 2"}
                    className={`${input} font-mono text-xs`}
                  />
                  <p className="mt-1 px-1 text-[11px] text-gray-400">
                    한 줄에 규칙 하나. 회사는 운수사명의 첫 단어. 예) &quot;공항리무진, 121~300, 서울70사8, 3&quot; → 차번 255는 서울70사8255. 비우면 내장 규칙(공항리무진)을 씁니다.
                  </p>
                </div>
              )}
              {kind === "album" && (
                <div className="mt-2">
                  <p className="px-1 text-[11px] font-semibold text-gray-600">리포트 승무사원 교육 &lsquo;교육예정&rsquo; 문구 <span className="font-normal text-gray-400">(넣으면 교육예정·교육중·교육완료 선택)</span></p>
                  <input
                    value={custom.driverEduNote}
                    onChange={(e) => {
                      setPreset("");
                      setCustom({ ...custom, driverEduNote: e.target.value });
                    }}
                    maxLength={100}
                    placeholder="비우면 리포트에서 체크박스로 표시"
                    className={input}
                  />
                </div>
              )}
            </div>
          )}
          {kind !== "link" && (
            <div>
              <p className="pt-2 text-xs font-bold text-gray-500">{isChecklist(kind) ? <><Icon name="user" /> 직원 비밀번호 (필수)</> : <><Icon name="handshake" /> 협력업체 공용 비밀번호</>}</p>
              <div className="relative mt-1">
                <input
                  value={sharedPw}
                  onChange={(e) => setSharedPw(e.target.value)}
                  type={showSharedPw ? "text" : "password"}
                  autoComplete="off"
                  maxLength={40}
                  placeholder={isChecklist(kind) ? "직원들이 체크리스트에 들어올 때 쓰는 비밀번호 (4~40자)" : "비우면 기본값 wktks2020!!"}
                  className={`${input} pr-14`}
                />
                <button
                  type="button"
                  onClick={() => setShowSharedPw((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] text-gray-500 active:bg-gray-100"
                >
                  {showSharedPw ? "숨기기" : "보기"}
                </button>
              </div>
              <p className="mt-1 px-1 text-[11px] text-gray-400">
                {isChecklist(kind)
                  ? "직원이 홈에서 센터·이름을 고른 뒤 입력하는 공용 비밀번호입니다(관리자 비밀번호와 별개). 외부인은 명단과 이 비밀번호가 없어 못 들어옵니다. 만든 뒤에도 여기서 바꿀 수 있고, 바꾸면 전원 다시 로그인합니다."
                  : "진행현황 엑셀 다운로드와 대시보드 상세(설치 일정·운수사별 현황) 잠금을 푸는 비밀번호입니다. 관리자 비밀번호와 달리 협력업체에 알려 주는 용도이며, 4~40자. 만든 뒤에도 여기서 바꿀 수 있습니다."}
                {kind === "album" && editing && !sharedPw ? " 지금은 기본값을 쓰고 있습니다." : ""}
              </p>
            </div>
          )}
          {kind !== "link" && !isB820 && (
            <>
              <div>
                <input
                  value={slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(sanitizeSlug(e.target.value));
                  }}
                  disabled={!!editing}
                  maxLength={20}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="프로젝트 ID (영문) — 이름을 쓰면 자동으로 채워집니다"
                  className={`${input} disabled:text-gray-400`}
                />
                <p className={`mt-1 px-1 text-[11px] ${slug && !SLUG_RE.test(slug) ? "text-red-500" : "text-gray-400"}`}>
                  {slug
                    ? SLUG_RE.test(slug)
                      ? `주소: /p/${slug}`
                      : "영문 소문자로 시작하는 2~20자 (소문자·숫자·_)"
                    : "주소에 쓰이는 영문 ID (예: b900 → /p/b900)"}
                </p>
              </div>
              <div data-tour="security" className="space-y-2">
              <p className="pt-2 text-xs font-bold text-gray-500"><Icon name="lock" /> 보안 · 저장</p>
              <div className="relative">
                <input
                  value={adminPw}
                  onChange={(e) => setAdminPw(e.target.value)}
                  type={showPw ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder={editing ? "관리자 비밀번호 변경 (비우면 유지)" : "이 프로젝트의 관리자 비밀번호 (4자 이상)"}
                  className={`${input} pr-14`}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] text-gray-500 active:bg-gray-100"
                >
                  {showPw ? "숨기기" : "보기"}
                </button>
              </div>
              {kind === "album" && (!editing || editing.driveFolderId) && (
                <label className="flex items-start gap-2 rounded-xl bg-gray-50 px-3 py-2.5 text-xs text-gray-600">
                  <input
                    type="checkbox"
                    checked={shareLink}
                    onChange={(e) => setShareLink(e.target.checked)}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    구글드라이브 사진 폴더를 <b>링크가 있는 사용자에게 공유</b>(보기 전용)
                    <span className="block text-[11px] text-gray-400">
                      끄면 드라이브 계정 주인만 볼 수 있습니다. 안의 운수사·차량 폴더와 사진도 같은 설정을 따릅니다.
                    </span>
                  </span>
                </label>
              )}
              </div>
              {!editing && kind === "album" && (
                <div data-tour="forms" className="space-y-2">
                <p className="pt-2 text-xs font-bold text-gray-500"><Icon name="mail" /> 양식 · 알림</p>
                <div>
                  <textarea
                    value={reportMail}
                    onChange={(e) => setReportMail(e.target.value)}
                    rows={2}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="완료리포트 메일 수신자 (쉼표나 줄바꿈으로 구분, 선택)"
                    className={`${input} resize-none`}
                  />
                  <p className={`mt-1 px-1 text-[11px] ${badMail.length ? "text-red-500" : "text-gray-400"}`}>
                    {badMail.length
                      ? `형식이 잘못된 주소: ${badMail.join(", ")}`
                      : mailList.length
                        ? `${mailList.length}명 — 이 프로젝트의 금일 완료 리포트는 여기 적은 주소로만 발송됩니다.`
                        : "비워 두면 관리자 '메일 수신자' 탭에서 등록할 때까지 리포트 메일이 발송되지 않습니다."}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { setSlotsError(""); setSlotsOpen(true); }}
                  className="flex w-full items-center justify-between rounded-xl border border-dashed border-blue-200 bg-blue-50/60 px-3 py-2.5 text-left text-xs text-gray-600 active:bg-blue-100"
                >
                  <span>
                    <b>사진 양식 지정</b>
                    <span className="block text-[11px] text-gray-400">
                      {isDefaultSlots(photoSlots)
                        ? "B820 기본 양식 — 촬영 칸을 이 프로젝트에 맞게 바꾸려면 누르세요"
                        : `전용 양식 · 설치전 특이사항 ${photoSlots.check.length}칸 · 설치 전 ${photoSlots.before.length}칸 · 설치 후 ${photoSlots.after.length}칸`}
                    </span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap pl-2 text-blue-600">설정 ›</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setPledgeError(""); setPledgeOpen(true); }}
                  className="flex w-full items-center justify-between rounded-xl border border-dashed border-blue-200 bg-blue-50/60 px-3 py-2.5 text-left text-xs text-gray-600 active:bg-blue-100"
                >
                  <span>
                    <b>안전관리 서약서 양식 지정</b>
                    <span className="block text-[11px] text-gray-400">
                      {isDefaultPledgeTemplate(pledge)
                        ? `기준양식: ${PLEDGE_BASE_NAME} — 제목·회사명·교육내용을 바꾸려면 누르세요`
                        : `전용 양식 · 교육내용 ${pledge.eduItems.length}항목 · ${pledge.company}`}
                    </span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap pl-2 text-blue-600">설정 ›</span>
                </button>
                </div>
              )}
              {!editing && (
                <div data-tour="rawdata" className="rounded-xl border border-dashed border-emerald-200 bg-emerald-50/60 px-3 py-2.5 text-xs text-gray-600">
                  <p className="mb-1.5 font-bold text-gray-700">
                    {kind === "handover"
                      ? <><Icon name="folder-open" /> 차량 리스트 (로우데이터 · 노선별 차량현황 엑셀)</>
                      : kind === "osupdate"
                        ? <><Icon name="folder-open" /> 차량 리스트 (OS적용리스트 엑셀)</>
                        : <><Icon name="folder-open" /> 차량 리스트 (로우데이터 · 전개현황 엑셀)</>}
                  </p>
                  <input
                    ref={rawRef}
                    type="file"
                    accept=".xlsx,.xlsm,.xls"
                    disabled={later}
                    onChange={(e) => setRawFile(e.target.files?.[0] ?? null)}
                    className="block w-full text-xs text-gray-600 file:mr-2 file:rounded-lg file:border-0 file:bg-emerald-600 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white disabled:opacity-40"
                  />
                  <p className="mt-1 text-[11px] text-gray-400">
                    {isChecklist(kind)
                      ? rawFile
                        ? `${rawFile.name} — 만들면서 차량을 바로 등록합니다. 이후에는 관리자 '차량 업로드'로 바꿉니다.${kind === "osupdate" ? " 센터 배정은 관리자 '차량 업로드'에서 센터명을 적어 다시 올리거나 '센터 배정' 탭에서 합니다." : ""}`
                        : kind === "osupdate"
                          ? "첫 행 머리글에 차량번호·기종·운수사·노선이 있는 OS적용리스트 엑셀. 기종(서울시내버스/서울마을버스)으로 시내·마을을 나누고, 없으면 노선명으로 판정합니다. 센터까지 한 번에 배정하려면 만든 뒤 관리자 '차량 업로드'에서 센터명을 적어 올리세요."
                          : "첫 행 머리글에 버스영업소명·버스노선명·차량번호가 있는 엑셀(예: 노선별 차량현황). 차량번호 기준 1대 1행, 공동배차 차량은 노선을 이어 1대로 등록됩니다."
                      : rawFile
                        ? `${rawFile.name} — 만들면서 차량 리스트를 바로 등록합니다. 이후에는 대시보드 '설치일정 변경 업로드'로 바꿉니다.`
                        : "진행현황 양식 엑셀을 올리면 차량 리스트·설치 일정이 바로 등록됩니다."}
                  </p>
                  {kind === "album" && (
                    <div className="mt-2">
                      <RawDataGuide projectName={name} start={period.start} end={period.end} />
                    </div>
                  )}
                  <label className="mt-2 flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={later}
                      onChange={(e) => {
                        setLater(e.target.checked);
                        if (e.target.checked) {
                          setRawFile(null);
                          if (rawRef.current) rawRef.current.value = "";
                        }
                      }}
                      className="h-4 w-4"
                    />
                    <span>
                      <b>나중에 등록</b>
                      <span className="block text-[11px] text-gray-400">
                        {isChecklist(kind) ? "관리자 '차량 업로드' 탭에서 올립니다." : "대시보드에 처음 들어가면 업로드 안내 팝업이 뜹니다."}
                      </span>
                    </span>
                  </label>
                </div>
              )}
            </>
          )}
          {kind === "link" && !isB820 && (
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              type="url"
              inputMode="url"
              placeholder="앱 주소 (https://…)"
              className={input}
            />
          )}
          <div className="flex gap-2">
            {editing && (
              <button
                type="button"
                onClick={resetForm}
                disabled={busy}
                className="rounded-xl bg-gray-100 px-4 py-3 text-sm font-medium text-gray-600 active:bg-gray-200"
              >
                취소
              </button>
            )}
            <button
              type="button"
              data-tour="create-btn"
              onClick={submit}
              disabled={!canSubmit}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-brand-600 py-3 text-sm font-semibold text-white shadow-sm transition-transform active:scale-[.98] disabled:opacity-40"
            >
              <Svg d={editing ? UI.pencil : UI.plus} className="h-4 w-4" />
              {busy
                ? kind !== "link" && !editing
                  ? phase === "upload"
                    ? "차량 리스트 등록 중… (엑셀 반영)"
                    : isChecklist(kind)
                      ? "체크리스트 만드는 중…"
                      : "프로젝트 만드는 중… (10초 정도)"
                  : "처리 중…"
                : editing
                  ? "수정 저장"
                  : kind === "album"
                    ? "프로젝트 만들기"
                    : isChecklist(kind)
                      ? "체크리스트 만들기"
                      : "링크 카드 추가"}
            </button>
          </div>
          {error && <p className="text-center text-xs text-red-600">{error}</p>}
        </div>
      </section>

      {/* 목록 */}
      <h2 className="mb-2 mt-6 text-xs font-semibold text-gray-500">
        등록된 프로젝트 <span className="font-normal text-gray-400">· 연필을 누르면 수정</span>
      </h2>
      <ul className="space-y-2">
        {projects.map((p) => {
          const ic = PROJECT_ICONS[p.icon];
          const asking = confirmSlug === p.slug;
          const isEditing = editing?.slug === p.slug;
          const sub =
            p.kind === "link"
              ? p.url ?? ""
              : p.slug === "b820"
                ? "이 앱 자체 (/b820) · 기본 프로젝트"
                : `${projectHome(p.slug)} · ${KIND_LABEL[p.kind]}`;
          return (
            <li
              key={p.slug}
              className={`flex flex-wrap items-center gap-3 rounded-2xl px-3 py-3 shadow-sm ring-1 transition-colors ${
                isEditing ? "bg-blue-50 ring-blue-200" : "bg-white ring-black/5"
              }`}
            >
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${ic.tint}`}>
                <Svg d={ic.d} className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-gray-800">{p.name}</span>
                <span className="block truncate text-xs text-gray-400">{sub}</span>
                {p.kind === "album" && p.driveFolderId && (
                  <a
                    href={`https://drive.google.com/drive/folders/${p.driveFolderId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="block truncate text-xs text-blue-500"
                  >
                    구글드라이브 「{p.name}」 폴더 열기{driveShared[p.slug] ? " · 링크 공유 중" : " · 비공개"}
                  </a>
                )}
              </span>
              <span
                aria-label={`색상 ${CARD_COLORS[p.color].label}`}
                className={`h-3.5 w-3.5 shrink-0 rounded-full ${CARD_COLORS[p.color].dot}`}
              />
              <button
                type="button"
                onClick={() => startEdit(p)}
                disabled={busy}
                aria-label={`${p.name} 수정`}
                className={`shrink-0 rounded-lg p-2 transition-colors ${
                  isEditing ? "bg-brand-600 text-white" : "text-gray-400 active:bg-brand-50 active:text-brand-600"
                }`}
              >
                <Svg d={UI.pencil} className="h-4 w-4" />
              </button>
              {p.slug !== "b820" && (
                <button
                  type="button"
                  onClick={() => remove(p)}
                  disabled={busy || (asking && p.kind !== "link" && confirmText.trim() !== p.slug)}
                  aria-label={asking ? "정말 삭제" : `${p.name} 삭제`}
                  className={`flex shrink-0 items-center gap-1 rounded-lg px-2 py-2 text-xs transition-all duration-150 disabled:opacity-40 ${
                    asking ? "bg-red-600 font-semibold text-white" : "text-gray-400 active:bg-red-50 active:text-red-600"
                  }`}
                >
                  <Svg d={UI.trash} className="h-4 w-4" />
                  {asking && "정말 삭제"}
                </button>
              )}
              {/* 앨범 프로젝트 삭제 확인 — ID를 그대로 입력해야 버튼이 켜진다 */}
              {asking && p.kind !== "link" && (
                <div className="mt-2 w-full basis-full rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <p className="font-semibold">
                    {isChecklist(p.kind)
                      ? <><Icon name="warn" /> 이 프로젝트의 차량·완료 체크·작업자 명단이 전부 삭제됩니다.</>
                      : <><Icon name="warn" /> 이 프로젝트의 차량·설치기록·사진·서약서 데이터가 전부 삭제됩니다.</>}
                  </p>
                  <p className="mt-1 text-red-700/80">
                    {p.kind === "album" && (
                      <>
                        구글드라이브의 「{p.name}」 사진 폴더(운수사·차량 폴더와 사진 전부)도 함께 <b>영구 삭제</b>됩니다.{" "}
                      </>
                    )}
                    되돌릴 수 없으니 확인을 위해 프로젝트 ID <b>{p.slug}</b> 를 입력하세요.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <input
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      placeholder={p.slug}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      className="min-w-0 flex-1 rounded-lg border border-red-200 bg-white px-3 py-2 text-base focus:border-red-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmSlug("");
                        setConfirmText("");
                        setError("");
                      }}
                      className="rounded-lg bg-white px-3 py-2 text-xs text-gray-600 ring-1 ring-gray-200"
                    >
                      취소
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {/* 사진 양식 팝업 — 생성 시 app_settings.photo_slots 로 저장된다 */}
      {slotsOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setSlotsOpen(false)}>
          <div
            className="flex max-h-[90vh] w-full max-w-md flex-col rounded-t-2xl bg-white sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
              <h3 className="text-base font-bold text-gray-900">사진 양식 지정</h3>
              <button type="button" onClick={() => setSlotsOpen(false)} className="text-sm text-gray-400">
                닫기
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
              <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs leading-relaxed text-gray-600">
                새 프로젝트의 촬영 칸(설치전 특이사항 · 설치 전 · 설치 후)을 정합니다. 만든 뒤에도 관리자 「사진 양식」 탭에서 바꿀 수 있습니다.
              </p>
              <SlotEditor value={photoSlots} onChange={(n) => { setPhotoSlots(n); setSlotsError(""); }} />
              {slotsError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{slotsError}</p>}
            </div>
            <div className="flex gap-2 border-t border-gray-100 px-4 py-3">
              <button
                type="button"
                onClick={() => { setPhotoSlots(DEFAULT_SLOTS); setSlotsError(""); }}
                disabled={isDefaultSlots(photoSlots)}
                className="rounded-xl border border-gray-300 px-4 py-2.5 text-sm text-gray-600 active:bg-gray-100 disabled:opacity-40"
              >
                기본 양식으로
              </button>
              <button
                type="button"
                onClick={() => {
                  const v = validateSlotConfig(photoSlots);
                  if (typeof v === "string") return setSlotsError(v);
                  setPhotoSlots(toSlotConfigJson(v)); // 공백 정리된 값으로
                  setSlotsOpen(false);
                }}
                className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-semibold text-white active:bg-brand-700"
              >
                적용
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 서약서 양식 팝업 — 생성 시 app_settings.safety_pledge 로 저장된다 */}
      {pledgeOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setPledgeOpen(false)}>
          <div className="flex max-h-[90vh] w-full max-w-md flex-col rounded-t-2xl bg-white sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
              <h3 className="text-base font-bold text-gray-900">안전관리 서약서 양식</h3>
              <button type="button" onClick={() => setPledgeOpen(false)} className="text-sm text-gray-400">
                닫기
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
              <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs leading-relaxed text-gray-600">
                기준양식: <b>{PLEDGE_BASE_NAME}</b>. 서약서 PDF의 제목·회사명·교육내용·서약 문구를 이 프로젝트에 맞게 고칩니다. 만든 뒤에도
                관리자 「서약서 양식」 탭에서 바꿀 수 있습니다.
              </p>
              <PledgeTemplateEditor
                value={pledge}
                onChange={(n) => { setPledge(n); setPledgeError(""); }}
                titlePlaceholder={`비우면 자동 — ${name || "<프로젝트명>"} 안전관리 서약서`}
              />
              {pledgeError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{pledgeError}</p>}
            </div>
            <div className="flex gap-2 border-t border-gray-100 px-4 py-3">
              <button
                type="button"
                onClick={() => { setPledge(DEFAULT_PLEDGE_TEMPLATE); setPledgeError(""); }}
                disabled={isDefaultPledgeTemplate(pledge)}
                className="rounded-xl border border-gray-300 px-4 py-2.5 text-sm text-gray-600 active:bg-gray-100 disabled:opacity-40"
              >
                기준양식으로
              </button>
              <button
                type="button"
                onClick={() => {
                  const v = validatePledgeTemplate(pledge);
                  if (typeof v === "string") return setPledgeError(v);
                  setPledge(v);
                  setPledgeOpen(false);
                }}
                className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-semibold text-white active:bg-brand-700"
              >
                적용
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
