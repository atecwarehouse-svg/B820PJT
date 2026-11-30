import Link from "next/link";
import { listProjects, projectHome } from "@/lib/project";
import HelpBot from "@/components/HelpBot";
import { TourStartButton } from "@/components/GuideTour";
import { CARD_COLORS, PROJECT_ICONS, Svg, UI, type ColorKey } from "@/components/ProjectIcon";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "프로젝트 산출물 관리",
};

// 정사각형 색 카드 — 색은 CARD_COLORS 키(등록 시 선택), 글씨·아이콘은 흰색
const card = (color: ColorKey) =>
  `group flex aspect-square flex-col items-center justify-center gap-2.5 rounded-2xl p-3 text-center text-white shadow-sm transition-transform duration-150 active:scale-[.97] ${CARD_COLORS[color].card}`;
const tile =
  "flex h-16 w-16 items-center justify-center rounded-2xl bg-white/15 transition-transform duration-200 group-active:scale-110";

// 첫 화면 — 프로젝트 선택. 레지스트리(public.projects)의 카드를 전부 보여준다.
//   album: 이 앱 안의 프로젝트(B820=/b820, 그 외=/p/<slug>) / link: 다른 앱 주소로 이동
// 카드는 위에서부터 순서대로 떠오르고(animate-rise + 지연), 누르면 살짝 눌린다.
export default async function ProjectSelectPage() {
  const projects = await listProjects();
  const rise = (i: number) => ({ animationDelay: `${100 + i * 70}ms` });

  return (
    <main className="relative min-h-screen">
      <div className="relative mx-auto max-w-md px-4 pb-16 pt-14">
        {/* 우측 상단: 물음표 → 사용방법(/help), 톱니바퀴 → 프로젝트 관리(추가·수정·삭제, 관리자 비밀번호). 첫 화면에 별도 추가 버튼은 두지 않는다 */}
        <div className="absolute right-4 top-4 flex gap-2 motion-safe:animate-fade-in">
          {/* 물음표 = 새 프로젝트 만들기 튜토리얼 시작(전체 설명서 /help는 튜토리얼 마지막 화면에서) */}
          <TourStartButton
            aria-label="사용 방법"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/80 text-gray-500 shadow-sm ring-1 ring-black/5 backdrop-blur transition-colors active:text-blue-600"
          >
            <Svg d={UI.help} className="h-5 w-5" />
          </TourStartButton>
          <Link
            href="/projects"
            aria-label="프로젝트 관리"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/80 text-gray-500 shadow-sm ring-1 ring-black/5 backdrop-blur transition-transform duration-300 active:rotate-90 active:text-blue-600"
          >
            <Svg d={UI.gear} className="h-5 w-5" />
          </Link>
        </div>

        <header className="mb-8 flex flex-col items-center text-center motion-safe:animate-rise">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-sm">
            <Svg d={UI.grid} className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900">프로젝트 산출물 관리</h1>
          <p className="mt-1.5 text-sm text-gray-500">작업할 프로젝트를 선택하세요</p>
        </header>

        <ul className="grid grid-cols-2 gap-3">
          {projects.map((p, i) => {
            const inner = (
              <>
                <span className={tile}>
                  <Svg d={PROJECT_ICONS[p.icon].d} className="h-9 w-9" />
                </span>
                <span className="line-clamp-2 block text-sm font-bold leading-snug">{p.name}</span>
                {p.description && (
                  <span className="line-clamp-2 block text-[11px] leading-snug text-white/75">
                    {p.description}
                  </span>
                )}
              </>
            );
            return (
              <li key={p.slug} className="motion-safe:animate-rise" style={rise(i)}>
                {/* 프로젝트 카드는 <Link> 대신 <a>(새로 불러오기) — 프로젝트 홈은 모두 같은 화면 파일(/b820)이라
                    앱 안 이동이면 Next 라우터가 먼저 연 프로젝트 화면을 그대로 재사용한다(11/30 재현) */}
                <a href={p.kind !== "link" ? projectHome(p.slug) : (p.url ?? "#")} className={card(p.color)}>
                  {inner}
                </a>
              </li>
            );
          })}

          {/* 프로젝트 만들기 — 프로젝트 관리(관리자 비밀번호)의 만들기 폼으로 */}
          <li className="motion-safe:animate-rise" style={rise(projects.length)}>
            <Link
              href="/projects"
              data-tour="new-card"
              className="group flex aspect-square flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed border-gray-300 bg-white/60 p-3 text-center transition-all duration-150 active:scale-[.97] active:bg-white"
            >
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gray-100 text-gray-500 transition-transform duration-300 group-active:rotate-90">
                <Svg d={UI.plus} className="h-8 w-8" />
              </span>
              <span className="block text-sm font-semibold text-gray-700">프로젝트 만들기</span>
              <span className="block text-[11px] text-gray-400">B820과 같은 앱을 새로</span>
            </Link>
          </li>
        </ul>
      </div>
      <HelpBot />
    </main>
  );
}
