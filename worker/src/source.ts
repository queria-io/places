// 索引の置き場。Queria の places データセット (FDL のリポジトリ) の refs/heads/main が指すバージョンの
// Parquet を、data.queria.io から HTTP の Range で読む。Sync で main が進めば、デプロイなしで読む先が切り替わる
import {
  cachedStore,
  type DataOrigin,
  datasetStore,
  Unavailable,
  versionName,
} from "@queria-io/api-kit";
import {
  type FooterCache,
  openRef,
  type Ref,
  openParquet,
  type ParquetFile,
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

/** データセットごとの refs/heads/main と、開いた表。バージョンが変わらなければ、開いたファイルをそのまま使う */
const mains = new Map<
  string,
  { store: Store; main: Ref; last?: { id: string; loaded: { version: string; tables: Tables } } }
>();

/**
 * 読む先。リクエストには今わかっているバージョンで答え、refs/heads/main は裏で読み直す (waitUntil に渡す)。
 * Sync で main が進めば、読み直しが終わった次のリクエストから新しいバージョンを読む。読み直しに失敗したら今のバージョンを使い続ける
 */
export const loadTables = async (
  dataset: string,
  origin: DataOrigin,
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
      loaded: { version: versionName("places", v), tables: openTables(e.store, v, cache) },
    };
  return e.last.loaded;
};
