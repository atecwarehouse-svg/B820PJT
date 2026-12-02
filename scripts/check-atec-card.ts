// ATEC 카드 테마(lib/teams.ts atecTheme) 점검 — 실행: npx tsx scripts/check-atec-card.ts
import assert from "node:assert/strict";
import { atecTheme } from "../lib/teams";
import { sheetToCard } from "../lib/report-sheet";

const msg = (body: unknown[]) => ({
  type: "message",
  attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: { type: "AdaptiveCard", version: "1.4", body } }],
});
type Out = { attachments: { content: { body: Record<string, unknown>[] } }[] };

// 일반 카드: 로고 → 큰 제목(이모지 제거) → FactSet은 강조 상자 → 푸터
const a = atecTheme(msg([
  { type: "TextBlock", text: "🚨 관리자 호출", size: "Large", color: "Attention" },
  { type: "FactSet", facts: [{ title: "차량번호", value: "데모70바1007" }] },
  { type: "TextBlock", text: "📝 메모" },
])) as Out;
const b = a.attachments[0].content.body;
assert.equal(b[0].type, "Image");
assert.equal(b[1].text, "관리자 호출");
assert.equal(b[1].size, "ExtraLarge");
assert.equal(b[1].color, "Attention"); // 원래 색은 유지
assert.equal(b[2].type, "Container");
assert.equal(b[2].style, "emphasis");
assert.equal(b[3].text, "📝 메모"); // 본문은 그대로
assert.equal(b.at(-1)!.type, "ColumnSet");

// 보고 시트 카드: 머리띠 상자는 그대로, 로고·푸터만 붙음
const sheet = sheetToCard({ tag: "태그", title: "제목", kpis: [], sections: [] } as unknown as Parameters<typeof sheetToCard>[0]) as Out;
const s = (atecTheme(sheet) as Out).attachments[0].content.body;
assert.equal(s[0].type, "Image");
assert.equal(s[1].style, "accent");
assert.equal(s.length, sheet.attachments[0].content.body.length + 2);

// 모양이 다른 값은 건드리지 않음
assert.deepEqual(atecTheme({ text: "x" }), { text: "x" });
console.log("atecTheme OK");
