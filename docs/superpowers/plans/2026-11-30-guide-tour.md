# 새 프로젝트 만들기 튜토리얼(GuideTour) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 첫 화면 물음표를 누르면 실제 화면 위에서 스포트라이트+말풍선으로 새 프로젝트 만들기를 단계별 안내한다.

**Architecture:** 단계 표와 순수 이동 로직은 `lib/guide-tour.ts`, 화면(오버레이·말풍선·시작 버튼)은 클라이언트 컴포넌트 `components/GuideTour.tsx` 하나로 루트 레이아웃에 렌더. 진행 상태는 sessionStorage, 대상은 각 화면 요소의 `data-tour` 속성. 새 라이브러리 없음.

**Tech Stack:** Next.js 14 App Router, React, Tailwind(에이텍 테마 토큰), lucide 아이콘(`components/Icon.tsx`), tsx 검증 스크립트, puppeteer-core(로컬 Chrome).

**Spec:** `docs/superpowers/specs/2026-11-30-guide-tour-design.md`

## Global Constraints
- 물음표를 눌렀을 때만 시작 — 어떤 화면에서도 자동으로 뜨지 않는다(11/13 사용자 "불편").
- 튜토리얼은 저장·생성·클릭을 대신하지 않는다. 「만들기」는 사용자가 직접.
- 화면 문구에 이모지 금지 → `components/Icon.tsx`(lucide). 색은 에이텍 테마(brand-600 등).
- 애니메이션은 `motion-safe:` 접두사.
- fixed 요소 조상에 transform 금지(메모리 교훈) — 오버레이는 body 직계(layout)에서 `fixed`, z-index는 DonePopup·ProjectTutorial 시트보다 위(`z-[200]`).
- 기존 `/help` 페이지는 유지(마지막 단계에서 링크).

## Review Focus
1. 이미 관리자 로그인 상태(쿠키 30분)로 시작 → 비밀번호 단계가 자동으로 건너뛰어져야 함 (Task 1 테스트 `skips login when form already present`).
2. 종류를 양도양수/OS/링크로 바꾼 상태 → 사진첩 전용 칸(양식·알림, 로우데이터, 기능 프리셋) 단계는 건너뜀 (Task 1 테스트 `skips absent explanation targets`).
3. 튜토리얼 도중 사용자가 다른 화면으로 가 버림 → 말풍선은 숨고 하단에 「튜토리얼 진행 중 · 그만하기」 알약이 남아야 함(갇히지 않게) (Task 2 puppeteer 확인).
4. 스크롤·화면 회전 → 스포트라이트가 대상 위치를 따라감 (Task 2: scroll·resize 리스너, puppeteer에서 스크롤 후 좌표 확인).
5. 「이전」으로 화면 이동이 필요한 단계(다른 페이지)로 돌아가려 할 때 → 같은 페이지 안 단계까지만 이전 가능 (Task 1 테스트 `prev stops at page boundary`).

---

### Task 1: 단계 표와 이동 로직 (`lib/guide-tour.ts`)

**Files:**
- Create: `lib/guide-tour.ts`
- Test: `scripts/check-guide-tour.ts` (assert 기반, `npx tsx scripts/check-guide-tour.ts`)

**Interfaces:**
- Produces:
  ```ts
  export type TourStep = {
    id: string;              // = 대상 data-tour 값 (중앙 팝업 단계는 대상 없음 → target: null)
    target: string | null;   // document.querySelector(`[data-tour="${target}"]`)
    page: RegExp;            // location.pathname 매칭
    action?: boolean;        // true = 「다음」 없음, 이후 단계 대상이 화면에 나타나면 그 단계로 이동
    title: string;
    body: string;
    icon: IconName;          // components/Icon.tsx
  };
  export const TOUR_STEPS: TourStep[];             // 아래 14단계
  export const TOUR_KEY = "guideTour";              // sessionStorage 키, 값 = 현재 단계 index(문자열)
  /** dir 방향으로 from 다음의 '보여줄 수 있는' 단계. present(target)=대상이 지금 DOM에 있는가, path=현재 경로.
   *  같은 page인데 대상이 없는 설명 단계는 건너뛴다. page가 다른 단계에 닿으면 그 index를 돌려준다(화면 이동 대기). 끝이면 -1 */
  export function stepFrom(from: number, dir: 1 | -1, path: string, present: (t: string) => boolean): number;
  /** 행동 단계 i에서: i 이후 단계 중 page가 path와 맞고 대상이 present인 첫 index, 없으면 null */
  export function actionJump(i: number, path: string, present: (t: string) => boolean): number | null;
  /** 「이전」 가능 여부 — 직전 보여줄 단계가 같은 page일 때만 */
  export function canGoBack(i: number, path: string, present: (t: string) => boolean): boolean;
  ```

단계 표(스펙 순서, page·target·action 고정값):
| # | id/target | page | action |
|---|---|---|---|
| 0 | welcome / null | `^/$` | |
| 1 | new-card | `^/$` | ✓ |
| 2 | login | `^/projects$` | ✓ |
| 3 | kind-tabs | `^/projects$` | |
| 4 | look (아이콘·색·미리보기) | `^/projects$` | |
| 5 | basic (이름·설명·기간) | `^/projects$` | |
| 6 | features (기능 선택) | `^/projects$` | |
| 7 | security | `^/projects$` | |
| 8 | forms (메일·사진·서약서) | `^/projects$` | |
| 9 | rawdata | `^/projects$` | |
| 10 | create-btn | `^/projects$` | ✓ (말풍선에 「만들지 않고 끝내기」 → 마지막 단계) |
| 11 | open-home | `^/projects$` | ✓ |
| 12 | setup-band | `^/p/[^/]+$` | |
| 13 | done / null | `.*` | |

- [ ] **Step 1: 실패하는 검증 스크립트 작성** — `scripts/check-guide-tour.ts`에 `node:assert`로:
  - `skips login when form already present`: path `/projects`, present={kind-tabs,…}, `actionJump(1, "/projects", p)` === 3
  - `skips absent explanation targets`: present에 forms·rawdata 없음 → `stepFrom(7, 1, "/projects", p)` === 10
  - `waits for page change`: `stepFrom(1, 1, "/", p)` === 2 (page 다름 → 그 index)
  - `prev stops at page boundary`: `canGoBack(3, "/projects", p)` === false (2는 action·login 대상 없음, 1은 다른 page)
  - `end returns -1`: `stepFrom(13, 1, "/x", p)` === -1
  - `table sanity`: `TOUR_STEPS.length === 14`, 첫·마지막 target === null, id 중복 없음
- [ ] **Step 2:** `npx tsx scripts/check-guide-tour.ts` → 모듈 없음으로 FAIL
- [ ] **Step 3:** `lib/guide-tour.ts` 구현(위 시그니처, 문구는 스펙 단계 초안을 한두 문장으로 다듬어 채움)
- [ ] **Step 4:** 같은 명령 → `guide-tour OK` 출력, exit 0
- [ ] **Step 5:** 커밋 `튜토리얼 단계 표·이동 로직(lib/guide-tour.ts)`

### Task 2: 오버레이 컴포넌트·시작 버튼·첫 화면 연결

**Files:**
- Create: `components/GuideTour.tsx` (`"use client"`)
- Modify: `app/layout.tsx` (body 끝에 `<GuideTour />`), `app/page.tsx` (물음표 `<Link href="/help">` → `<TourStartButton>` 같은 모양·aria-label "사용 방법", 「프로젝트 만들기」 카드 `<Link>`에 `data-tour="new-card"`)

**Interfaces:**
- Consumes: Task 1의 `TOUR_STEPS`, `TOUR_KEY`, `stepFrom`, `actionJump`, `canGoBack`
- Produces: `export default function GuideTour(): JSX.Element | null`, `export function TourStartButton(props: { className?: string; children: React.ReactNode; "aria-label"?: string })` — 누르면 sessionStorage `guideTour="0"` 저장 후 `window.dispatchEvent(new Event("guide-tour"))`

동작(구현 결정):
- sessionStorage 읽기/쓰기는 try/catch. `guide-tour` 이벤트·`popstate`·경로 변경(usePathname)·300ms 간격 대상 탐색(최대 2초)으로 갱신.
- 대상 있음 → `getBoundingClientRect()` 위치에 투명 상자 + `box-shadow: 0 0 0 9999px rgba(0,0,0,.55)` + brand 테두리 반짝임, 대상 `scrollIntoView({block:"center"})`; scroll·resize 시 재계산. 오버레이는 `pointer-events-none`, 단 대상 영역은 클릭 통과(행동 단계에서 실제 요소를 누를 수 있게), 말풍선은 `pointer-events-auto`.
- 말풍선: 대상 아래 공간이 충분하면 아래, 아니면 위. 머리에 아이콘 원 + `n / 14` 진행 막대, 본문, 버튼 「이전」(canGoBack일 때) 「다음」(설명 단계) 「그만하기」. 행동 단계는 「다음」 대신 "직접 눌러 보세요" 안내(10번은 「만들지 않고 끝내기」).
- target null 단계 = 가운데 카드(0: [시작하기][그만], 13: 축하 + 「전체 설명서 보기」=`/help` 링크 + [닫기]).
- 현재 단계의 page가 경로와 다르면 말풍선 숨기고 하단 가운데 알약 「튜토리얼 진행 중 · 그만하기」.
- 그만하기·닫기 = sessionStorage 키 삭제.

- [ ] **Step 1:** 컴포넌트 구현 + layout·page 수정
- [ ] **Step 2:** `npx eslint components/GuideTour.tsx app/page.tsx app/layout.tsx && npx tsc --noEmit -p .` → 출력 없음
- [ ] **Step 3:** 로컬 `npm run build && npx next start -p 3300`(3000/3100은 다른 앱) 후 puppeteer(Chrome `C:/Program Files/Google/Chrome/Application/chrome.exe`, 390×844): `/` → 물음표 클릭 → 0단계 카드 보임 → 「시작하기」 → `[data-tour=new-card]` 위에 스포트라이트(상자 좌표 ≈ 대상 좌표 ±4px) 스크린샷. 스크롤 후 좌표 재확인. `/help`로 직접 이동 시 하단 알약 보임.
- [ ] **Step 4:** 커밋 `튜토리얼 오버레이·물음표로 시작`

### Task 3: 화면 요소에 대상 표시 달기

**Files:**
- Modify: `components/AdminLogin.tsx`(비밀번호 입력+버튼 감싸는 요소에 `data-tour="login"`)
- Modify: `components/ProjectAdmin.tsx` — 새 프로젝트 폼에만(`!editing`): 종류 탭 div `kind-tabs`, 미리보기 카드+아이콘·색 영역 `look`, 기본 정보 묶음 `basic`, 기능 선택 div `features`, 보안·저장 묶음 `security`, 양식·알림 묶음 `forms`, 로우데이터(RawDataGuide·나중에 등록) 묶음 `rawdata`, 만들기 버튼 `create-btn`. 묶음 요소가 없으면 그 칸들만 감싸는 `<div data-tour>` 추가(레이아웃 클래스 변화 없이).
- Modify: `components/DonePopup.tsx` — `DoneAction`에 `tour?: string` 추가해 `<a>/<button>`에 `data-tour={a.tour}`; ProjectAdmin의 완료 팝업 "프로젝트 홈" 이동 액션들(사진첩 "프로젝트 홈으로 이동 →", 체크리스트 "프로젝트 홈 열기")에 `tour: "open-home"`
- Modify: `components/ProjectTutorial.tsx` — '처음 설정 안내' 띠 버튼에 `data-tour="setup-band"`

- [ ] **Step 1:** 속성 추가
- [ ] **Step 2:** `npx tsc --noEmit -p .` 통과, `grep -o 'data-tour="[a-z-]*"' -r components app | sort -u`가 표의 target 12개 전부 포함
- [ ] **Step 3:** puppeteer 전체 흐름(로컬 next start, 운영 DB는 읽기만): 물음표 → 시작 → 카드 클릭 → 로그인(관리자 비번) → 3~9단계 「다음」 순서대로 스크린샷 → 10단계에서 「만들지 않고 끝내기」 → 13단계 축하 카드. 종류를 '양도양수'로 바꾼 뒤 다시 시작하면 forms·rawdata 단계가 건너뛰어지는지. 12단계는 sessionStorage `guideTour="12"` 넣고 `/p/b800air` 열어 띠 스포트라이트 확인. **만들기는 누르지 않는다.**
- [ ] **Step 4:** 커밋 `튜토리얼 대상 표시(data-tour)` → `git push origin main`(서버 자동 배포 2분) → 서버 주소에서 Step 3 흐름 한 번 더(홈 하단 커밋 7자리로 반영 확인)
