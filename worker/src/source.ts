// 索引の置き場。sdb deploy (sdb.config.ts) が R2 に置いた索引のうち、使用中のバージョンを読む。
// 索引が新しくなれば、デプロイなしで読む先が切り替わる
import { createClient, loadManifest, type Manifest } from "static-db-builder/client";

import { type Database, search } from "./sdb.generated.ts";

/** 索引のファイルの読み方。path は置き場からのパス */
export type Files = {
  /** ファイル全体。無ければ null */
  files: (path: string) => Promise<ArrayBuffer | null>;
  /** ファイルの一部 */
  range: (path: string, offset: number, length: number) => Promise<ArrayBuffer>;
};

/** 前方一致が多い接頭辞で、前方一致する place_keys の行数と、キーがちょうど同じ行数 */
export type Broad = { matches: number; same: number };

export type Index = {
  /** 答えの source.version に出すバージョンの名前 */
  version: string;
  /** 索引の検索 (sdb.tables.ts の indexes) */
  db: Database;
  /** 前方一致が多い接頭辞。ほかの接頭辞の前方一致は 4,096 行まで */
  broad: ReadonlyMap<string, Broad>;
};

/** 前方一致が多い接頭辞を全件読む */
export const broadOf = async (db: Database): Promise<Index["broad"]> =>
  new Map((await db.broad_prefixes.all()).map(({ prefix, ...count }) => [prefix, count]));

/** R2 のバケットから読む */
export const bucketFiles = (bucket: R2Bucket): Files => ({
  files: async (path) => (await bucket.get(path))?.arrayBuffer() ?? null,
  range: async (path, offset, length) => {
    const file = await bucket.get(path, { range: { offset, length } });
    if (!file) throw new Error(`missing ${path}`);
    return file.arrayBuffer();
  },
});

/** 使用中のバージョンを指すファイルのほかは、一度書いたら変わらない */
const immutable = (path: string): boolean => !path.startsWith("current/");

/** 変わらないファイルを拠点のキャッシュに置く期限 (1 日) */
const TTL = 86_400;

/** 置いた中身のバイト数。書き込みの途中で切れたものを、読むときに見分ける */
const SIZE = "x-size";

/** 拠点のキャッシュから中身を読む。無いか、途中で切れていれば undefined */
const hitOf = async (
  cache: Pick<Cache, "match">,
  url: string,
): Promise<ArrayBuffer | undefined> => {
  const hit = await cache.match(url).catch(() => undefined);
  const data = await hit?.arrayBuffer().catch(() => undefined);
  return data && hit?.headers.get(SIZE) === String(data.byteLength) ? data : undefined;
};

/**
 * 変わらないファイルを拠点のキャッシュ (Cache API) に置き、新しい isolate が R2 から読み直さないようにする。
 * キャッシュは読みを減らすだけで、読み書きに失敗したら R2 から読む
 */
export const cachedFiles = (
  { files, range }: Files,
  cache: Pick<Cache, "match" | "put">,
  /** キャッシュに書く処理を渡す (ctx.waitUntil)。返した Promise は読み取りが待つので、応答を待たせないときは何も返さない */
  later: (p: Promise<unknown>) => unknown = (p) => p,
): Files => {
  const through = async <T extends ArrayBuffer | null>(
    path: string,
    part: string,
    read: () => Promise<T>,
  ): Promise<T | ArrayBuffer> => {
    if (!immutable(path)) return read();
    const url = `https://index.invalid/${path}${part}`;
    const hit = await hitOf(cache, url);
    if (hit) return hit;
    const body = await read();
    if (body) {
      const headers = {
        "cache-control": `public, max-age=${TTL}`,
        [SIZE]: String(body.byteLength),
      };
      await later(cache.put(url, new Response(body.slice(0), { headers })).catch(() => {}));
    }
    return body;
  };
  return {
    files: (path) => through(path, "", () => files(path)),
    range: (path, offset, length) =>
      through(path, `?offset=${offset}&length=${length}`, () => range(path, offset, length)),
  };
};

/**
 * データセットのバージョンの名前 (places-<日付>-<ID の頭 8 文字>)。
 * ID は UUID v7 なので、頭の 48 ビットが作った時刻 (ミリ秒) になる
 */
export const versionName = (id: string): string => {
  const created = new Date(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16));
  return `places-${created.toISOString().slice(0, 10).replaceAll("-", "")}-${id.slice(0, 8)}`;
};

type Kept = { manifest: Manifest; broad: Index["broad"] };

/** 検索がバージョンごとに 1 回だけ読むもの (前方一致のファイルの一覧)。SDB が読み終えたものだけを入れる */
type Memory = Map<string, unknown>;

const open = async (
  io: Files,
  memory: Memory,
  kept: Kept | undefined,
): Promise<{ index: Index; kept: Kept }> => {
  const manifest = kept?.manifest ?? (await loadManifest(search.destination, io.files));
  const db: Database = await createClient(search, { ...io, manifest, memory });
  const broad = kept?.broad ?? (await broadOf(db));
  return {
    index: { version: versionName(manifest.sourceVersion), db, broad },
    kept: { manifest, broad },
  };
};

/** 使用中のバージョンを確かめ直す間隔 (ミリ秒) */
const MAX_AGE = 60_000;

/**
 * 索引を開く関数を作る。読み終えた目録・broad_prefixes・前方一致のファイルの一覧を覚えて使い回し、クライアントはリクエストごとに作る。
 * 途中の Promise はリクエストの間で使い回さない。Workers では、作ったリクエストが先に終わると
 * (入力途中の autocomplete の取り消しなど) 決着しないため。
 * リクエストには覚えているバージョンで答え、使用中のバージョンは裏で確かめ直す (waitUntil に渡す)
 */
export const indexOpener = (now: () => number = Date.now) => {
  const memory: Memory = new Map();
  let kept: Kept | undefined;
  let checkedAt = 0;
  return async (io: Files, waitUntil?: (p: Promise<unknown>) => void): Promise<Index> => {
    const refresh = async () => {
      const opened = await open(io, memory, undefined);
      kept = opened.kept;
      return opened.index;
    };
    if (!kept) {
      checkedAt = now();
      return refresh();
    }
    if (now() - checkedAt > MAX_AGE) {
      checkedAt = now();
      // 確かめ直しに失敗したら、次の間隔まで今のバージョンを使い続ける
      const checking = refresh().catch((e: unknown) =>
        console.error("cannot refresh the index", e),
      );
      waitUntil?.(checking);
    }
    return (await open(io, memory, kept)).index;
  };
};
