// 索引の置き場。Queria の places データセット (FDL のリポジトリ) の refs/heads/main が指すバージョンの
// Parquet を、data.queria.io から HTTP の Range で読む。Sync で main が進めば、デプロイなしで読む先が切り替わる
import {
  type FooterCache,
  type HttpOptions,
  openRef,
  type Ref,
  openParquet,
  type ParquetFile,
  httpStore,
  r2Store,
  type Store,
  tableFiles,
  type Version,
} from "@queria-io/fdl";

import type { Index } from "./search";

/** 読む表。FDL では右の名前 (スキーマ.表) で引く */
export const TABLES = {
  key: "search.place_keys",
  top: "search.prefix_places",
  near: "search.nearby_places",
  place: "search.places",
} as const;

/**
 * 表のファイル。使うときに開き (フッターを読む)、開いたものを覚えておく。place_keys は key_bucket ごとの
 * ファイルに分けてあり、入力の 1 文字目のファイルだけを開く
 */
export type Tables = Index & {
  near: () => Promise<ParquetFile[]>;
  place: () => Promise<ParquetFile[]>;
};

/** 応答に載せるバージョン (places-日付-ID の頭 8 桁) */
export const versionName = (v: Version): string =>
  `places-${v.record.created_at.slice(0, 10).replaceAll("-", "")}-${v.record.id.slice(0, 8)}`;

/** 索引を読めなかった (502 internal で返す)。トークンの失効・上限の超過・data.queria.io の障害もここに入る */
export class Unavailable extends Error {}

/**
 * 開き終えた結果を覚える。開いている途中の Promise は覚えない。Workers では、あるリクエストが作った Promise を
 * 別のリクエストで待つと、作ったリクエストが先に終わったとき (入力途中の autocomplete の取り消しなど) に決着せず
 * 失敗し続けるため。同時に来たリクエストはそれぞれ開き、先に終えたものを残す
 */
const once = <K, T>(open: (key: K) => Promise<T>): ((key: K) => Promise<T>) => {
  const kept = new Map<K, T>();
  return async (key) => {
    const hit = kept.get(key);
    if (hit !== undefined) return hit;
    const value = await open(key);
    kept.set(key, value);
    return value;
  };
};

/** バージョンの表のファイルを、使うときに開く。削除ファイルのある表は、Parquet だけを読むこの Worker では読めないので止める */
export const openTables = (store: Store, v: Version, cache?: FooterCache): Tables => {
  const files = (table: string, path?: string) => {
    const data = (tableFiles(v, table) ?? []).filter(
      (f) => path === undefined || f.key.includes(path),
    );
    if (data.some((f) => f.deletes)) {
      return Promise.reject(new Unavailable(`${table} has deletes`));
    }
    return Promise.all(data.map((f) => openParquet(store, f, { cache })));
  };
  const table = once((name: string) => files(name));
  return {
    key: once((bucket: number) => files(TABLES.key, `/key_bucket=${bucket}/`)),
    top: () => table(TABLES.top),
    near: () => table(TABLES.near),
    place: () => table(TABLES.place),
  };
};

/**
 * 中身の変わらないオブジェクトか。データファイル (Parquet) とバージョンのファイルは、バージョンごとに別のキーに置かれ、
 * 書いたあとは変わらない。refs と expired.json は変わる
 */
export const immutable = (key: string): boolean =>
  key.endsWith(".parquet") || (key.startsWith("versions/") && !key.endsWith("/expired.json"));

/** 変わらないオブジェクトを拠点に置く期間。data.queria.io がこれらに付ける期限 (1 日) にそろえる */
const IMMUTABLE_TTL = 86_400;
/**
 * 変わるオブジェクト (refs など) を拠点に置く期間。data-gateway の判定のキャッシュと同じ 60 秒。
 * Sync で main が進んでから読む先が切り替わるまで、最大でこれだけ遅れる
 */
const MUTABLE_TTL = 60;
/** 無いオブジェクトも置く (expired.json はふつう無い)。置いた印のヘッダー */
const MISSING = "x-fdl-missing";

/**
 * data.queria.io から読んだものを、拠点の Cache API に置いて読む。isolate をまたいで残るので、冷えた isolate でも
 * refs・バージョンのファイル・よく読む行グループは data.queria.io まで取りに行かずに済む。
 * 変わらないオブジェクトは 1 日、変わるオブジェクト (refs・fdl.json・expired.json) は 60 秒置く
 */
export const cachedStore = (
  store: Store,
  cache: Pick<Cache, "match" | "put">,
  base: string,
): Store => {
  const url = (kind: string, key: string, suffix = "") =>
    `${base}${kind}/${encodeURI(key)}${suffix}`;
  // 中身は変わらないオブジェクトでも、読んでよいか (凍結・非公開化) は変わるので、それが届くまでの上限を
  // data.queria.io と同じにする。無いオブジェクトは印のヘッダーを付けて置く
  const kept = (ttl: number, body: string | ArrayBuffer | null) =>
    new Response(body ?? "", {
      headers: {
        "cache-control": `public, max-age=${ttl}`,
        ...(body === null ? { [MISSING]: "1" } : {}),
      },
    });
  // キャッシュは読みを省くだけ。match に失敗したら store から読み、put の失敗は無視する
  const match = (at: string) => cache.match(at).catch(() => undefined);
  const put = (at: string, ttl: number, body: string | ArrayBuffer | null) =>
    cache.put(at, kept(ttl, body)).catch(() => {});
  return {
    text: async (key) => {
      const at = url("text", key);
      const hit = await match(at);
      if (hit) return hit.headers.has(MISSING) ? null : hit.text();
      const text = await store.text(key);
      // 変わらないオブジェクトが無いのは、まだ書かれていないか読み違い。置かずに次も読みに行く
      if (immutable(key)) {
        if (text !== null) await put(at, IMMUTABLE_TTL, text);
      } else await put(at, MUTABLE_TTL, text);
      return text;
    },
    size: (key) => store.size(key),
    range: async (key, offset, length) => {
      if (!immutable(key)) return store.range(key, offset, length);
      const at = url("range", key, `?offset=${offset}&length=${length}`);
      const hit = await match(at);
      if (hit) return hit.arrayBuffer();
      const bytes = await store.range(key, offset, length);
      await put(at, IMMUTABLE_TTL, bytes);
      return bytes;
    },
  };
};

/** データセットごとの refs/heads/main と、開いた表。バージョンが変わらなければ、開いたファイルをそのまま使う */
const mains = new Map<
  string,
  { store: Store; main: Ref; last?: { id: string; loaded: { version: string; tables: Tables } } }
>();

/** データセット (handle/name) の FDL のリポジトリの URL */
export const datasetUrl = (dataset: string): string =>
  `https://data.queria.io/datasets/${dataset}/`;

/** データセットの置き場。自分の R2 バケット (セルフホスト。datasets/<dataset>/ の下に写してある) か、data.queria.io の読み方 */
export type Origin = HttpOptions | R2Bucket;

const isBucket = (origin: Origin): origin is R2Bucket => "head" in origin;

/**
 * データセットの読み口。読みの失敗は Unavailable にする。
 * 行グループの読みは検索の処理の中で走るので、ここで包まないと上限の超過などが 500 になる
 */
export const datasetStore = (dataset: string, origin: Origin): Store => {
  const store = isBucket(origin)
    ? r2Store(origin, `datasets/${dataset}/`)
    : httpStore(datasetUrl(dataset), origin);
  const unavailable = (e: unknown): never => {
    throw new Unavailable("索引を読めません", { cause: e });
  };
  return {
    text: (key) => store.text(key).catch(unavailable),
    size: (key) => store.size(key).catch(unavailable),
    range: (key, offset, length) => store.range(key, offset, length).catch(unavailable),
  };
};

/**
 * 読む先。リクエストには今わかっているバージョンで答え、refs/heads/main は裏で読み直す (waitUntil に渡す)。
 * Sync で main が進めば、読み直しが終わった次のリクエストから新しいバージョンを読む。読み直しに失敗したら今のバージョンを使い続ける
 */
export const loadTables = async (
  dataset: string,
  origin: Origin,
  cache: FooterCache,
  waitUntil?: (p: Promise<unknown>) => void,
  objects?: Cache,
): Promise<{ version: string; tables: Tables }> => {
  let entry = mains.get(dataset);
  if (!entry) {
    const remote = datasetStore(dataset, origin);
    const store = objects
      ? cachedStore(remote, objects, `https://fdl.invalid/object/${encodeURIComponent(dataset)}/`)
      : remote;
    entry = { store, main: openRef(store, "refs/heads/main") };
    mains.set(dataset, entry);
  }
  const e = entry;
  const v = await e.main.current();
  waitUntil?.(e.main.refresh().catch(console.error));
  if (e.last?.id !== v.record.id)
    e.last = {
      id: v.record.id,
      loaded: { version: versionName(v), tables: openTables(e.store, v, cache) },
    };
  return e.last.loaded;
};
