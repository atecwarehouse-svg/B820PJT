// Google Drive 사진 저장소 헬퍼 — 서버 전용.
// OAuth 2.0(리프레시 토큰) + drive.file 스코프로 앱이 만든 파일만 접근.
// 업로드/다운로드/삭제만 수행. 화면 표시는 /api/photo/[id] 프록시(lib/photo-url.ts) 사용.

import { google } from "googleapis";
import { Readable } from "node:stream";
import { currentProject, isDefault } from "@/lib/project";

// drive.file: 이 앱이 생성/열람한 파일에만 접근 (검증 불필요한 비민감 스코프).
export const GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

function oauthClient() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "Google 환경변수 누락: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN",
    );
  }
  const client = new google.auth.OAuth2(clientId, clientSecret);
  client.setCredentials({ refresh_token: refreshToken });
  return client;
}

type Drive = ReturnType<typeof google.drive>;

// 웜 인스턴스에서 클라이언트(액세스 토큰 포함)를 재사용해 요청마다 토큰 재발급을 피한다.
let cachedDrive: Drive | null = null;

function drive(): Drive {
  if (!cachedDrive) {
    cachedDrive = google.drive({ version: "v3", auth: oauthClient() });
  }
  return cachedDrive;
}

const FOLDER_MIME = "application/vnd.google-apps.folder";

function rootFolderId(): string {
  const id = process.env.GDRIVE_FOLDER_ID;
  if (!id) throw new Error("GDRIVE_FOLDER_ID 환경변수 누락");
  return id;
}

// 현재 프로젝트의 사진 루트 — B820은 env 루트, 그 외 프로젝트는 만들 때 생성한 프로젝트 폴더
async function projectRoot(): Promise<string> {
  const p = await currentProject();
  // 폴더 없는 프로젝트(양도양수 체크리스트)가 env 루트(B820 폴더)로 떨어지면 안 된다
  if (!isDefault(p.slug) && !p.driveFolderId) throw new Error("이 프로젝트에는 구글드라이브 폴더가 없습니다.");
  return p.driveFolderId ?? rootFolderId();
}

// 파일/폴더를 휴지통으로 (30일 복구 가능). 영구 삭제가 실패했을 때의 폴백.
export async function trashFile(fileId: string): Promise<void> {
  try {
    await drive().files.update({ fileId, requestBody: { trashed: true } });
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
}

// 폴더 영구 삭제 — 안의 운수사·차량 폴더와 사진까지 전부 지워진다(복구 불가). 프로젝트 삭제·생성 되감기에 사용.
export async function deleteFolder(fileId: string): Promise<void> {
  try {
    await drive().files.delete({ fileId });
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
}

// 폴더 이름 변경 — 프로젝트명을 바꾸면 드라이브 폴더명도 따라간다.
export async function renameFile(fileId: string, name: string): Promise<void> {
  await drive().files.update({ fileId, requestBody: { name } });
}

// '링크가 있는 모든 사용자'(보기) 공유 켜기/끄기 — 프로젝트 폴더에 걸면 안의 운수사·차량 폴더와 사진이 상속한다.
// 기본은 비공개(앱 계정만). 두 번 켜도 권한이 중복 생기지 않게 먼저 조회한다.
export async function setLinkSharing(fileId: string, on: boolean): Promise<void> {
  const d = drive();
  const { data } = await d.permissions.list({ fileId, fields: "permissions(id,type,role)" });
  const anyone = (data.permissions ?? []).find((p) => p.type === "anyone");
  if (on && !anyone) {
    await d.permissions.create({ fileId, requestBody: { type: "anyone", role: "reader" } });
  } else if (!on && anyone?.id) {
    await d.permissions.delete({ fileId, permissionId: anyone.id });
  }
}

export async function isLinkShared(fileId: string): Promise<boolean> {
  const { data } = await drive().permissions.list({ fileId, fields: "permissions(type)" });
  return (data.permissions ?? []).some((p) => p.type === "anyone");
}

export function folderLink(folderId: string): string {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

// 새 앨범 프로젝트의 드라이브 폴더(내 드라이브 루트, B820 사진 폴더와 형제). 프로젝트 생성 시 1회.
// 이름으로 찾아 재사용하지 않고 항상 새로 만든다 — 이름 검색은 운수사·차량 폴더 등 앱이 만든
// 모든 폴더에 걸리므로, 같은 이름의 기존 폴더를 프로젝트 폴더로 잡았다가 삭제/휴지통 처리될 수 있다.
export async function createProjectFolder(name: string): Promise<string> {
  const created = await drive().files.create({
    requestBody: { name, mimeType: FOLDER_MIME },
    fields: "id",
  });
  if (!created.data.id) throw new Error(`폴더 생성 실패: ${name}`);
  return created.data.id;
}

function isNotFound(e: unknown): boolean {
  const code = (e as { code?: number; status?: number })?.code ?? (e as { status?: number })?.status;
  return code === 404;
}

// 부모 폴더 안에서 이름이 일치하는 하위 폴더를 찾고, 없으면 만든다.
// (drive.file 스코프 — 앱이 만든 폴더만 검색/생성 가능)
async function ensureFolder(d: Drive, name: string, parentId: string): Promise<string> {
  const safe = name.replace(/['\\]/g, "\\$&"); // 쿼리 인젝션 방지(따옴표 이스케이프)
  const res = await d.files.list({
    q: `mimeType='${FOLDER_MIME}' and name='${safe}' and '${parentId}' in parents and trashed=false`,
    fields: "files(id)",
    spaces: "drive",
    pageSize: 1,
  });
  const found = res.data.files?.[0]?.id;
  if (found) return found;

  const created = await d.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    fields: "id",
  });
  if (!created.data.id) throw new Error(`폴더 생성 실패: ${name}`);
  return created.data.id;
}

// 폴더 ID 인메모리 캐시 — 업로드마다 하는 files.list 왕복(운수사/차량 폴더 탐색)을 절약.
// 폴더가 밖에서 삭제됐을 수 있으므로 업로드 실패 시 캐시를 비우고 한 번 재시도한다.
const folderCache = new Map<string, string>();

async function ensureFolderCached(d: Drive, name: string, parentId: string): Promise<string> {
  const key = `${parentId}/${name}`;
  const hit = folderCache.get(key);
  if (hit) return hit;
  const id = await ensureFolder(d, name, parentId);
  folderCache.set(key, id);
  return id;
}

// 업로드. 경로: 루트(GDRIVE_FOLDER_ID) [/ topFolder] / 운수사 / 차량번호 [/ subfolder] / {fileName}
// subfolder: 차량 폴더 안 하위 폴더명 (예: "차량이상유무(인천70바1273)")
// topFolder: 루트 바로 아래 별도 갈래 (예: "LTE모뎀불량" — 설치 사진첩과 섞이지 않게)
// 항상 '새 파일'을 만들고 그 Drive 파일 ID를 반환한다. (기존 파일 삭제는 호출부가
// DB 저장 성공을 확인한 뒤 deletePhoto로 수행 — 부분 실패로 인한 깨짐/고아 방지)
export async function uploadPhoto(opts: {
  plate: string;
  operator: string;
  fileName: string; // 저장 파일명 (확장자 포함). 예: 설치전_인천70바1273_GPS안테나.jpg
  body: Buffer;
  contentType?: string;
  subfolder?: string;
  topFolder?: string;
  rootId?: string; // 프로젝트 폴더 ID — 요청 밖(스크립트)에서 부를 때. 없으면 현재 요청의 프로젝트 폴더
}): Promise<string> {
  const d = drive();
  try {
    return await createPhotoFile(d, opts);
  } catch (e) {
    // 캐시된 폴더 ID가 유효하지 않을 가능성 — 캐시 비우고 한 번만 재시도
    if (folderCache.size === 0) throw e;
    folderCache.clear();
    return await createPhotoFile(d, opts);
  }
}

async function createPhotoFile(
  d: Drive,
  opts: {
    plate: string;
    operator: string;
    fileName: string;
    body: Buffer;
    contentType?: string;
    subfolder?: string;
    topFolder?: string;
    rootId?: string;
  },
): Promise<string> {
  const { plate, operator, fileName, body, contentType = "image/jpeg", subfolder, topFolder } = opts;
  const root = opts.rootId ?? (await projectRoot());
  const base = topFolder ? await ensureFolderCached(d, topFolder, root) : root;
  const operatorFolder = await ensureFolderCached(d, operator || "미지정", base);
  const plateFolder = await ensureFolderCached(d, plate, operatorFolder);
  const parentFolder = subfolder
    ? await ensureFolderCached(d, subfolder, plateFolder)
    : plateFolder;
  const res = await d.files.create({
    requestBody: { name: fileName, parents: [parentFolder] },
    media: { mimeType: contentType, body: Readable.from(body) },
    fields: "id",
  });
  const newId = res.data.id;
  if (!newId) throw new Error("Google Drive 업로드 실패: 파일 ID 없음");
  return newId;
}

// 이름으로 폴더 find-or-create (My Drive 루트, 앱 소유). drive.file라 앱이 만든 폴더만 검색됨.
async function ensureNamedFolder(d: Drive, name: string): Promise<string> {
  const safe = name.replace(/['\\]/g, "\\$&");
  const res = await d.files.list({
    q: `mimeType='${FOLDER_MIME}' and name='${safe}' and trashed=false`,
    fields: "files(id)",
    spaces: "drive",
    pageSize: 1,
  });
  const found = res.data.files?.[0]?.id;
  if (found) return found;
  const created = await d.files.create({
    requestBody: { name, mimeType: FOLDER_MIME },
    fields: "id",
  });
  if (!created.data.id) throw new Error(`폴더 생성 실패: ${name}`);
  return created.data.id;
}

export type ExportKind = "PDF" | "엑셀" | "서약서";

// 내보내기 파일(엑셀/PDF/서약서)을 프로젝트별 보관 폴더에 업로드. {id, link(파일), folderLink(폴더), folderName} 반환.
//   B820: 지금처럼 내 드라이브의 "인천B820 PDF" / "인천B820 엑셀" / "인천B820 서약서" (이름으로 찾기)
//   그 외: 프로젝트 폴더 아래 "<프로젝트명> PDF" 등 (전역 이름 검색 안 함 — 프로젝트끼리 섞이지 않게)
export async function uploadExport(
  kind: ExportKind,
  fileName: string,
  body: Buffer,
  mimeType: string,
): Promise<{ id: string; link: string; folderLink: string; folderName: string }> {
  const d = drive();
  const p = await currentProject();
  if (!isDefault(p.slug) && !p.driveFolderId) throw new Error("이 프로젝트에는 구글드라이브 폴더가 없습니다.");
  const folderName = isDefault(p.slug) ? `인천B820 ${kind}` : `${p.name} ${kind}`;
  const folderId =
    isDefault(p.slug) || !p.driveFolderId
      ? await ensureNamedFolder(d, folderName)
      : await ensureFolderCached(d, folderName, p.driveFolderId);
  const res = await d.files.create({
    requestBody: { name: fileName, parents: [folderId] },
    media: { mimeType, body: Readable.from(body) },
    fields: "id, webViewLink",
  });
  if (!res.data.id) throw new Error("내보내기 파일 업로드 실패: 파일 ID 없음");
  return {
    id: res.data.id,
    link: res.data.webViewLink ?? "",
    folderLink: `https://drive.google.com/drive/folders/${folderId}`,
    folderName,
  };
}

export async function downloadPhoto(fileId: string): Promise<Buffer> {
  const res = await drive().files.get(
    { fileId, alt: "media" },
    { responseType: "arraybuffer" },
  );
  return Buffer.from(res.data as ArrayBuffer);
}

export async function deletePhoto(fileId: string): Promise<void> {
  try {
    await drive().files.delete({ fileId });
  } catch (e) {
    if (!isNotFound(e)) throw e; // 이미 없으면 무시
  }
}
