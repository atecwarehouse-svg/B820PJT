// 새 프로젝트 만들기 튜토리얼(게임식 안내) — 단계 표와 이동 규칙. 화면은 components/GuideTour.tsx.
// 대상은 각 화면 요소의 data-tour 속성. 화면을 바꾸면(칸 추가·이동) 여기 단계와 data-tour도 같이 고친다.
// 설계: docs/superpowers/specs/2026-11-30-guide-tour-design.md
import type { IconName } from "@/components/Icon";

export type TourStep = {
  id: string;
  target: string | null; // [data-tour="..."] — null이면 화면 가운데 카드
  page: RegExp; // 이 단계가 보이는 경로(location.pathname)
  action?: boolean; // 「다음」 없음 — 비춘 곳을 직접 누르면(다음 단계 대상이 나타나면) 넘어감
  title: string;
  body: string;
  icon: IconName;
};

export const TOUR_KEY = "guideTour"; // sessionStorage, 값 = 현재 단계 index

const HOME = /^\/$/;
const PROJECTS = /^\/projects$/;

export const TOUR_STEPS: TourStep[] = [
  { id: "welcome", target: null, page: HOME, icon: "rocket", title: "새 프로젝트를 같이 만들어 볼까요?",
    body: "실제 화면 위에서 한 단계씩 비춰 드릴게요. 중간에 언제든 그만둘 수 있고, 프로젝트는 마지막에 직접 「만들기」를 눌러야 생깁니다." },
  { id: "new-card", target: "new-card", page: HOME, action: true, icon: "files", title: "여기서 시작해요",
    body: "「프로젝트 만들기」 카드를 눌러 보세요." },
  { id: "login", target: "login", page: PROJECTS, action: true, icon: "unlock", title: "관리자 확인",
    body: "관리자 비밀번호를 넣고 들어가세요. 한 번 들어가면 30분 동안은 다시 묻지 않아요." },
  { id: "kind-tabs", target: "kind-tabs", page: PROJECTS, icon: "sheets", title: "어떤 프로젝트인가요?",
    body: "사진첩은 설치 사진·진행현황 앱, 양도양수·OS업데이트는 직원용 차량 체크리스트, 링크는 다른 앱 주소를 카드로만 걸어요." },
  { id: "look", target: "look", page: PROJECTS, icon: "palette", title: "첫 화면 카드 모양",
    body: "아이콘과 색을 고르면 왼쪽 미리보기처럼 첫 화면에 카드가 생겨요. 나중에 바꿀 수 있어요." },
  { id: "basic", target: "basic", page: PROJECTS, icon: "edit", title: "이름과 기간",
    body: "프로젝트명은 카드·구글드라이브 폴더·엑셀 제목에 그대로 쓰여요. 기간은 빈 양식의 날짜 칸에 들어가요." },
  { id: "features", target: "features", page: PROJECTS, icon: "puzzle", title: "쓸 기능 고르기",
    body: "B820형(인천 시내버스)과 B830형(공항버스 — 배차표 엑셀·수량 차감) 중 가까운 쪽을 누르면 기능이 한 번에 채워져요." },
  { id: "security", target: "security", page: PROJECTS, icon: "lock", title: "비밀번호",
    body: "이 프로젝트 전용 관리자 비밀번호와, 협력업체가 진행현황을 받을 때 쓰는 공용 비밀번호를 정해요." },
  { id: "forms", target: "forms", page: PROJECTS, icon: "mail", title: "리포트 메일·양식",
    body: "금일 완료 리포트를 받을 메일, 촬영할 사진 칸(사진 양식), 안전 서약서 양식을 미리 정할 수 있어요. 비워 두고 나중에 관리자 페이지에서 해도 돼요." },
  { id: "rawdata", target: "rawdata", page: PROJECTS, icon: "upload", title: "차량 리스트",
    body: "전개현황(로우데이터) 엑셀이 있으면 붙이세요. 만들면서 차량이 바로 등록돼요. 없으면 「나중에 등록」을 고르세요." },
  { id: "create-btn", target: "create-btn", page: PROJECTS, action: true, icon: "check", title: "준비됐으면 만들기",
    body: "직접 눌러야 프로젝트가 생겨요(10초쯤 걸려요). 지금은 구경만 하려면 「만들지 않고 끝내기」를 누르세요." },
  { id: "open-home", target: "open-home", page: PROJECTS, action: true, icon: "home", title: "만들어졌어요!",
    body: "프로젝트 홈으로 들어가 보세요." },
  { id: "setup-band", target: "setup-band", page: /^\/p\/[^/]+$/, icon: "compass", title: "처음 설정 안내",
    body: "이 띠를 누르면 남은 설정이 체크리스트로 나와요. 필수 3개(차량 리스트·설치팀·메일)만 채우면 현장에서 바로 쓸 수 있어요." },
  { id: "done", target: null, page: /.*/, icon: "flag", title: "튜토리얼 끝!",
    body: "언제든 첫 화면 물음표로 다시 볼 수 있어요. 기능별 자세한 설명은 전체 설명서에 있어요." },
];

/** dir 방향의 다음 '보여줄 수 있는' 단계. 경로가 다른 단계에 닿으면 그 index(화면 이동 대기),
 *  같은 경로인데 대상이 없는 단계는 건너뜀. 범위 밖이면 -1 */
export function stepFrom(from: number, dir: 1 | -1, path: string, present: (t: string) => boolean): number {
  for (let i = from + dir; i >= 0 && i < TOUR_STEPS.length; i += dir) {
    const s = TOUR_STEPS[i];
    if (!s.page.test(path)) return i;
    if (s.target === null || present(s.target)) return i;
  }
  return -1;
}

/** 행동 단계 i 이후, 지금 화면에 대상이 나타난 첫 단계(없으면 null) — 사용자가 실제로 눌러 화면이 바뀐 것 */
export function actionJump(i: number, path: string, present: (t: string) => boolean): number | null {
  for (let j = i + 1; j < TOUR_STEPS.length; j++) {
    const s = TOUR_STEPS[j];
    if (s.target && s.page.test(path) && present(s.target)) return j;
  }
  return null;
}

/** 「이전」 — 직전 보여줄 단계가 같은 화면일 때만 */
export function canGoBack(i: number, path: string, present: (t: string) => boolean): boolean {
  const j = stepFrom(i, -1, path, present);
  return j >= 0 && TOUR_STEPS[j].page.test(path);
}
