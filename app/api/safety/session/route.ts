import { NextRequest, NextResponse } from "next/server";
import { currentProject, isDefault, projectPath } from "@/lib/project";
import { getCustom } from "@/lib/settings";
import { sendPledgeLinkCard } from "@/lib/teams";
import { originFromRequest } from "@/lib/install-status";
import { createServiceClient } from "@/lib/supabase/server";
import { checkAdminPassword, isAdmin } from "@/lib/admin-auth";
import { deletePhoto } from "@/lib/gdrive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface CreateBody {
  manager_name?: string;
  manager_sig?: string; // 안전관리자 서명 PNG data URL
  operator?: string;
  location?: string;
  install_date?: string; // YYYY-MM-DD
  quantity?: string;
  start_time?: string;
  end_time?: string;
}

// POST /api/safety/session  → 안전관리 서약서 세션 생성 (공유 링크용)
// 안전관리자가 이름·운수사·장소·설치일자를 입력하면 세션 1개를 만들고 id를 반환한다.
export async function POST(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json(
      { error: "관리자 인증이 필요합니다." },
      { status: 401 },
    );
  }
  const body = (await req.json()) as CreateBody;
  const manager = (body.manager_name ?? "").trim();
  if (!manager) {
    return NextResponse.json(
      { error: "안전관리자 이름을 입력하세요." },
      { status: 400 },
    );
  }
  const managerSig = body.manager_sig ?? "";
  if (!managerSig.startsWith("data:image/")) {
    return NextResponse.json(
      { error: "안전관리자 서명을 입력하세요." },
      { status: 400 },
    );
  }

  const supabase = createServiceClient();

  const payload: Record<string, unknown> = {
    manager_name: manager,
    manager_sig: managerSig,
    operator: body.operator?.trim() || null,
    location: body.location?.trim() || null,
    quantity: body.quantity?.trim() || null,
    start_time: body.start_time?.trim() || null,
    end_time: body.end_time?.trim() || null,
  };
  const installDate = (body.install_date ?? "").trim();
  if (installDate) payload.install_date = installDate;
  // 작업내용(서약서 PDF 상단) — DB 기본값은 B820 문구라 다른 프로젝트는 프로젝트명으로
  const project = await currentProject();
  if (!isDefault(project.slug)) payload.work_content = `${project.name} 설치`;

  const { data, error } = await supabase
    .from("pledge_sessions")
    .insert(payload)
    .select("id")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // 기능 선택 '서약서 링크 팀즈 발송'이 켜진 프로젝트 — 서명 링크 카드를 바로 보낸다(실패해도 세션은 유지)
  let teams: "sent" | "failed" | undefined;
  if ((await getCustom(project.slug)).flags.pledgeTeams) {
    const link = `${originFromRequest(req) || req.nextUrl.origin}${projectPath(project.slug, `/safety/${data.id}`)}`;
    teams = await sendPledgeLinkCard({
      projectName: isDefault(project.slug) ? undefined : project.name,
      manager,
      operator: payload.operator as string | null,
      location: payload.location as string | null,
      installDate: installDate || null,
      startTime: payload.start_time as string | null,
      quantity: payload.quantity as string | null,
      beforeUrl: link,
      afterUrl: `${link}?phase=after`,
    }).then(
      () => "sent" as const,
      (e) => {
        console.warn("[safety] 팀즈 서명 링크 발송 실패:", e instanceof Error ? e.message : e);
        return "failed" as const;
      },
    );
  }
  return NextResponse.json({ id: data.id, teams });
}

// DELETE /api/safety/session  body: { sessionId, password }
// 관리자 비밀번호가 맞아야 세션(및 서명 전체, FK cascade)을 삭제한다.
export async function DELETE(req: NextRequest) {
  const { sessionId, password } = (await req.json().catch(() => ({}))) as {
    sessionId?: string;
    password?: string;
  };
  if (!(await checkAdminPassword(password)) && !(await isAdmin())) {
    return NextResponse.json(
      { error: "관리자 비밀번호가 올바르지 않습니다." },
      { status: 401 },
    );
  }
  const id = (sessionId ?? "").trim();
  if (!id) {
    return NextResponse.json({ error: "세션 정보가 없습니다." }, { status: 400 });
  }

  const supabase = createServiceClient();

  // 구글드라이브에 보관된 서약서 PDF도 함께 삭제 (best-effort)
  const { data: sess } = await supabase
    .from("pledge_sessions")
    .select("drive_file_id")
    .eq("id", id)
    .maybeSingle();
  const driveId = (sess?.drive_file_id as string | null) ?? null;
  if (driveId) {
    await deletePhoto(driveId).catch(() => {});
  }

  // pledge_signatures 는 session_id on delete cascade 라 함께 삭제됨.
  const { error } = await supabase.from("pledge_sessions").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
