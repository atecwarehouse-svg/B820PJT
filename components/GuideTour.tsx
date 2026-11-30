"use client";

// 새 프로젝트 만들기 튜토리얼 — 실제 화면 위 스포트라이트 + 말풍선. 단계·규칙은 lib/guide-tour.ts.
// 첫 화면 물음표(TourStartButton)로만 시작한다(자동으로 뜨지 않음 — 11/13 사용자 "팝업 불편").
// 진행 단계는 sessionStorage라 화면을 넘어가도 이어지고, 탭을 닫으면 끝난다. 아무것도 대신 누르거나 저장하지 않는다.
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Icon from "@/components/Icon";
import { TOUR_KEY, TOUR_STEPS, actionJump, canGoBack, stepFrom } from "@/lib/guide-tour";

const EVENT = "guide-tour";
const read = (): number | null => {
  try {
    const v = sessionStorage.getItem(TOUR_KEY);
    return v === null || !(Number(v) in TOUR_STEPS) ? null : Number(v);
  } catch {
    return null;
  }
};
const write = (i: number | null) => {
  try {
    if (i === null) sessionStorage.removeItem(TOUR_KEY);
    else sessionStorage.setItem(TOUR_KEY, String(i));
  } catch {
    /* 저장 불가(사생활 보호 모드 등) — 이 화면 안에서만 진행 */
  }
};
const find = (t: string) => {
  const e = document.querySelector<HTMLElement>(`[data-tour="${t}"]`);
  return e && e.getClientRects().length > 0 ? e : null;
};
const present = (t: string) => !!find(t);

export function TourStartButton(props: { className?: string; children: React.ReactNode; "aria-label"?: string }) {
  return (
    <button
      type="button"
      aria-label={props["aria-label"]}
      className={props.className}
      onClick={() => {
        write(0);
        window.dispatchEvent(new Event(EVENT));
      }}
    >
      {props.children}
    </button>
  );
}

const PAD = 6;
const MISS_LIMIT = 7; // 대상이 ~2초(300ms×7) 안 보이면 그 설명 단계는 건너뜀

export default function GuideTour() {
  const path = usePathname() ?? "/";
  const [step, setStep] = useState<number | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [lost, setLost] = useState(false); // 행동 단계인데 누를 대상이 사라짐(예: 완료 팝업을 닫음) → 알약으로

  const go = (i: number | null) => {
    write(i);
    setStep(i);
    setRect(null);
    setLost(false);
  };

  // 시작 버튼·다른 탭 아님 — 같은 탭의 이벤트와 경로 변경 때 저장된 단계를 다시 읽는다
  useEffect(() => {
    const sync = () => setStep(read());
    sync();
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, [path]);

  // 진행 중: 대상 찾기·위치 추적·행동 단계 넘김
  useEffect(() => {
    if (step === null) return;
    const s = TOUR_STEPS[step];
    let misses = 0;
    let scrolled = false;
    const tick = () => {
      if (s.action) {
        const j = actionJump(step, path, present);
        if (j !== null) return go(j);
      }
      if (!s.page.test(path) || !s.target) return setRect(null);
      const e = find(s.target);
      if (!e) {
        if (++misses >= MISS_LIMIT) {
          if (s.action) setLost(true);
          else {
            const j = stepFrom(step, 1, path, present);
            return go(j < 0 ? null : j);
          }
        }
        return setRect(null);
      }
      setLost(false);
      if (!scrolled) {
        scrolled = true;
        // 화면보다 키 큰 칸(기능 선택 등)은 머리부터 보이게
        e.scrollIntoView({ block: e.offsetHeight > window.innerHeight * 0.6 ? "start" : "center", behavior: "smooth" });
      }
      setRect(e.getBoundingClientRect());
    };
    tick();
    const id = window.setInterval(tick, 300);
    const onMove = () => {
      const e = s.target && find(s.target);
      if (e) setRect(e.getBoundingClientRect());
    };
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, path]);

  if (step === null) return null;
  const s = TOUR_STEPS[step];
  const stop = () => go(null);
  const next = () => {
    const j = stepFrom(step, 1, path, present);
    go(j < 0 ? null : j);
  };
  const prev = () => go(stepFrom(step, -1, path, present));
  const total = TOUR_STEPS.length;

  // 이 단계의 화면이 아님(사용자가 다른 곳으로 감·화면 넘어가는 중) — 갇히지 않게 알약만
  if (!s.page.test(path) || lost) {
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[200] flex justify-center px-4 pb-[env(safe-area-inset-bottom)]">
        <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-gray-900/90 px-4 py-2 text-xs text-white shadow-lg">
          <Icon name="compass" /> 튜토리얼 진행 중
          <button type="button" onClick={stop} className="font-semibold text-brand-200 underline-offset-2 hover:underline">
            그만하기
          </button>
        </div>
      </div>
    );
  }

  const head = (
    <div className="flex items-center gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-lg text-white shadow-sm">
        <Icon name={s.icon} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[11px] font-semibold text-gray-400">
          <span>
            {step + 1} / {total}
          </span>
          <span className="h-1 flex-1 overflow-hidden rounded-full bg-gray-100">
            <span className="block h-full rounded-full bg-brand-600 transition-all" style={{ width: `${((step + 1) / total) * 100}%` }} />
          </span>
        </div>
        <h3 className="mt-0.5 text-base font-bold text-gray-900">{s.title}</h3>
      </div>
    </div>
  );
  const btn = "rounded-xl px-3.5 py-2 text-sm font-semibold";

  // 가운데 카드 — 시작·끝
  if (!s.target) {
    return (
      <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4">
        <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-xl motion-safe:animate-rise">
          {head}
          <p className="mt-3 text-sm leading-relaxed text-gray-600">{s.body}</p>
          <div className="mt-5 flex justify-end gap-2">
            {s.id === "welcome" ? (
              <>
                <button type="button" onClick={stop} className={`${btn} text-gray-500`}>
                  그만
                </button>
                <button type="button" onClick={next} className={`${btn} bg-brand-600 text-white`}>
                  시작하기
                </button>
              </>
            ) : (
              <>
                <a href="/help" onClick={() => write(null)} className={`${btn} text-brand-700`}>
                  전체 설명서 보기
                </a>
                <button type="button" onClick={stop} className={`${btn} bg-brand-600 text-white`}>
                  닫기
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!rect) return null; // 대상 찾는 중

  // 말풍선 자리 — 대상 아래 → 위 → (둘 다 좁으면: 키 큰 칸) 화면 아래에 고정. 어떤 경우에도 화면 밖으로 안 나가게
  const vh = window.innerHeight;
  const SPACE = 230;
  const place =
    vh - rect.bottom > SPACE ? { top: rect.bottom + PAD + 10 } : rect.top > SPACE ? { bottom: vh - rect.top + PAD + 10 } : { bottom: 16 };
  const box = { left: rect.left - PAD, top: rect.top - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2 };
  return (
    <>
      {/* 스포트라이트 — 대상 둘레만 밝게, 나머지는 어둡게. 클릭은 통과(행동 단계에서 실제 요소를 누름).
          반짝임은 테두리 따로 — 그림자에 걸면 어두운 층 전체가 깜빡인다 */}
      <div
        aria-hidden
        className="pointer-events-none fixed z-[200] rounded-2xl transition-all duration-200"
        style={{ ...box, boxShadow: "0 0 0 9999px rgba(0,0,0,.55)" }}
      />
      <div
        aria-hidden
        className="pointer-events-none fixed z-[200] rounded-2xl ring-2 ring-brand-400 transition-all duration-200 motion-safe:animate-pulse"
        style={box}
      />
      <div
        role="dialog"
        aria-label={s.title}
        className="fixed inset-x-4 z-[201] mx-auto max-w-sm rounded-3xl bg-white p-4 shadow-xl"
        style={place}
      >
        {head}
        <p className="mt-2 text-sm leading-relaxed text-gray-600">{s.body}</p>
        <div className="mt-3 flex items-center gap-2">
          <button type="button" onClick={stop} className={`${btn} px-2 text-gray-400`}>
            그만하기
          </button>
          <span className="flex-1" />
          {canGoBack(step, path, present) && (
            <button type="button" onClick={prev} className={`${btn} text-gray-600`}>
              이전
            </button>
          )}
          {s.id === "create-btn" ? (
            <button type="button" onClick={() => go(total - 1)} className={`${btn} bg-gray-100 text-gray-700`}>
              만들지 않고 끝내기
            </button>
          ) : s.action ? (
            <span className="text-xs font-semibold text-brand-600 motion-safe:animate-pulse">직접 눌러 보세요</span>
          ) : (
            <button type="button" onClick={next} className={`${btn} bg-brand-600 text-white`}>
              다음
            </button>
          )}
        </div>
      </div>
    </>
  );
}
