// 튜토리얼(GuideTour) 단계 이동 로직 점검 — npx tsx scripts/check-guide-tour.ts
import assert from "node:assert/strict";
import { TOUR_STEPS, actionJump, canGoBack, stepFrom } from "../lib/guide-tour";

const has = (...ids: string[]) => (t: string) => ids.includes(t);
const FORM = ["kind-tabs", "look", "basic", "features", "security", "forms", "rawdata", "create-btn"];

// table sanity
assert.equal(TOUR_STEPS.length, 14);
assert.equal(TOUR_STEPS[0].target, null);
assert.equal(TOUR_STEPS[13].target, null);
assert.equal(new Set(TOUR_STEPS.map((s) => s.id)).size, 14);

// skips login when form already present — 이미 로그인 상태면 카드(1) 다음 곧장 종류 탭(3)
assert.equal(actionJump(1, "/projects", has(...FORM)), 3);
// 로그인 화면이면 로그인 단계(2)로
assert.equal(actionJump(1, "/projects", has("login")), 2);
// 아직 첫 화면이면 대기
assert.equal(actionJump(1, "/", has("new-card")), null);

// skips absent explanation targets — 양도양수 등: 양식·로우데이터 칸 없음
assert.equal(stepFrom(7, 1, "/projects", has("kind-tabs", "look", "basic", "features", "security", "create-btn")), 10);

// waits for page change — 다음 단계가 다른 화면이면 그 index(이동 대기)
assert.equal(stepFrom(1, 1, "/", has("new-card")), 2);

// prev stops at page boundary
assert.equal(canGoBack(3, "/projects", has(...FORM)), false);
assert.equal(canGoBack(5, "/projects", has(...FORM)), true);

// end returns -1
assert.equal(stepFrom(13, 1, "/x", has()), -1);

console.log("guide-tour OK");
