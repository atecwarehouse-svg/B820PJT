// 완료보고 메일 테스트 발송 — 팀즈 카드 없이 메일만, 지정한 주소 한 곳으로. 운영 서버 컨테이너에서 실행:
//   docker compose exec web npx tsx scripts/test-report-mail.ts <slug> <받는주소> [YYYY-MM-DD]
// 날짜 생략 = 현재 업무일. 그 날짜에 1차(팀즈) 발송한 특이사항·점검·계획수량이 있으면 그대로 쓴다.
// 본문·첨부는 /api/report/send 메일과 같은 함수(buildReport·formatReport*·buildProgressXlsx), 제목 앞에 [테스트].
import nodemailer from "nodemailer";
import { loadInstallProgress, loadScheduleStats } from "../lib/stats";
import { buildReport, formatReportHtml, formatReportText, type ServiceCheck } from "../lib/report";
import { brandName, getProject, isDefault, reportLabel } from "../lib/project";
import { getSetting } from "../lib/settings";
import { buildProgressXlsx } from "../lib/export/build-progress-xlsx";
import { workDateString } from "../lib/work-day";

const [slug, to, dateArg] = process.argv.slice(2);

async function main() {
  if (!slug || !to?.includes("@")) throw new Error("사용법: <slug> <받는주소> [YYYY-MM-DD]");
  const date = dateArg ?? workDateString(new Date());
  const user = process.env.GMAIL_ADDRESS;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("GMAIL_ADDRESS / GMAIL_APP_PASSWORD 없음");
  const project = await getProject(slug);
  if (!project) throw new Error("프로젝트 없음: " + slug);

  const draft = JSON.parse((await getSetting(`daily_report_stage1:${date}`, slug)) ?? "null") as {
    notes?: string;
    planned?: number | null;
    check?: ServiceCheck | null;
  } | null;
  const notes = draft?.notes ?? "";
  const check = draft?.check ?? undefined;

  const [ip, sch] = await Promise.all([loadInstallProgress(slug), loadScheduleStats(slug)]);
  const report = buildReport({
    date,
    completedList: ip.completedList,
    scheduleDays: sch.days,
    planDays: sch.planDays,
    totalVehicles: ip.totalVehicles,
    cumDone: ip.complete,
    cumPlanned: sch.totalPlanned,
    plannedOverride: typeof draft?.planned === "number" ? draft.planned : null,
  });
  const label = reportLabel(project);
  const mailTag = isDefault(slug) ? "인천버스 B820" : project.name;
  const subject = `[테스트][${mailTag}] 설치 완료 보고 (${report.label}, ${report.dow}) — ${report.dailyDone}대`;
  const xlsx = await buildProgressXlsx({ slug, asOfDate: date, notes });

  await nodemailer
    .createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } })
    .sendMail({
      from: `${brandName(project)} 설치현황 <${user}>`,
      to,
      subject,
      text: formatReportText(report, notes, check, [], label),
      html: formatReportHtml(report, notes, check, [], label),
      attachments: [{ filename: xlsx.filename, content: xlsx.buffer }],
    });
  console.log(`보냄 → ${to} | ${subject}`);
  console.log(`금일 계획 ${report.dailyPlanned} · 완료 ${report.dailyDone} | 누적 계획 ${report.cumPlanned} · 누적 완료 ${report.cumDone} | 1차 내용 ${draft ? "있음" : "없음"} | 첨부 ${xlsx.filename}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
