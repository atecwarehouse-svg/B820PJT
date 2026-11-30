// 자체 서버용 양식 저장소(lib/supabase/local-storage.ts) 자체 점검 — 임시 폴더만 씀: npx tsx scripts/check-local-storage.ts
// 일정 업로드의 "백업 후 교체" 순서(remove→copy→remove→move→upload upsert)와 프로젝트 삭제(list→remove)를 그대로 흉내 낸다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { localStorageApi } from "../lib/supabase/local-storage";

(async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ls-check-"));
  try {
    const st = localStorageApi(root).from("templates");
    const text = async (k: string) => (await st.download(k)).data!.text();

    assert.notEqual((await st.download("없음.xlsx")).error, null);
    assert.equal((await st.upload("b800air/t.xlsx", Buffer.from("v1"))).error, null);
    assert.notEqual((await st.upload("b800air/t.xlsx", Buffer.from("x"))).error, null); // upsert 없으면 덮어쓰기 거부
    assert.notEqual((await st.upload("../밖.xlsx", Buffer.from("x"))).error, null); // 버킷 밖 경로 거부

    // 일정 업로드: 직전 양식 백업 후 새 양식으로 교체
    await st.remove(["b800air/t.new.xlsx"]);
    assert.equal((await st.copy("b800air/t.xlsx", "b800air/t.new.xlsx")).error, null);
    assert.notEqual((await st.copy("b800air/t.xlsx", "b800air/t.new.xlsx")).error, null); // 대상 있으면 실패(Supabase와 같게)
    await st.remove(["b800air/t.backup.xlsx"]);
    assert.equal((await st.move("b800air/t.new.xlsx", "b800air/t.backup.xlsx")).error, null);
    assert.equal((await st.upload("b800air/t.xlsx", Buffer.from("v2"), { upsert: true })).error, null);
    assert.equal(await text("b800air/t.xlsx"), "v2");
    assert.equal(await text("b800air/t.backup.xlsx"), "v1");

    // 프로젝트 삭제: 폴더 목록 → 전부 삭제
    const names = (await st.list("b800air")).data!.map((o) => o.name).sort();
    assert.deepEqual(names, ["t.backup.xlsx", "t.xlsx"]);
    await st.remove(names.map((n) => `b800air/${n}`));
    assert.deepEqual((await st.list("b800air")).data, []);
    assert.deepEqual((await st.list("없는폴더")).data, []);
    console.log("local-storage OK");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})();
