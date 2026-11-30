import { promises as fs } from "fs";
import path from "path";

// 자체 서버용: Supabase Storage 대신 디스크(<root>/<bucket>/<경로>)에 파일을 둔다.
// 앱이 실제로 쓰는 6개 메서드(download·upload·copy·move·remove·list)만, 같은 { data, error } 모양으로.
type R<T> = Promise<{ data: T | null; error: { message: string } | null }>;

async function wrap<T>(fn: () => Promise<T>): R<T> {
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    return { data: null, error: { message: e instanceof Error ? e.message : String(e) } };
  }
}

export function localStorageApi(root: string) {
  return {
    from(bucket: string) {
      const base = path.resolve(root, bucket);
      const p = (key: string) => {
        const full = path.resolve(base, key);
        if (!full.startsWith(base + path.sep)) throw new Error("잘못된 경로: " + key);
        return full;
      };
      const ensureDir = (f: string) => fs.mkdir(path.dirname(f), { recursive: true });
      return {
        download: (key: string) => wrap(async () => new Blob([await fs.readFile(p(key))])),
        upload: (key: string, body: Buffer | Uint8Array | ArrayBuffer, opts?: { upsert?: boolean }) =>
          wrap(async () => {
            const f = p(key);
            await ensureDir(f);
            await fs.writeFile(f, Buffer.from(body as ArrayBuffer), { flag: opts?.upsert ? "w" : "wx" });
            return { path: key };
          }),
        // Supabase와 같이: 대상이 이미 있으면 실패
        copy: (from: string, to: string) =>
          wrap(async () => {
            await ensureDir(p(to));
            await fs.copyFile(p(from), p(to), fs.constants.COPYFILE_EXCL);
            return { path: to };
          }),
        move: (from: string, to: string) =>
          wrap(async () => {
            await ensureDir(p(to));
            await fs.rename(p(from), p(to));
            return { message: "ok" };
          }),
        remove: (keys: string[]) =>
          wrap(async () => {
            for (const k of keys) await fs.rm(p(k), { force: true });
            return keys.map((name) => ({ name }));
          }),
        list: (prefix = "") =>
          wrap(async () => {
            const dir = prefix ? p(prefix) : base;
            const ents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
            return ents.filter((e) => e.isFile()).map((e) => ({ name: e.name }));
          }),
      };
    },
  };
}
