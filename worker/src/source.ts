// 索引の置き場。Queria の places_search データセット (FDL のリポジトリ) の refs/heads/main が指すバージョンの
// Parquet を、data.queria.io から HTTP の Range で読む。Sync で main が進めば、デプロイなしで読む先が切り替わる
import {
  type FooterCache,
  type HttpOptions,
  open,
  openParquet,
  type ParquetFile,
  httpStore,
  refreshing,
  type Store,
  tableFiles,
  type Version,
} from "@queria-io/fdl-js";

import type { Index } from "./search";

/** 読む表。FDL では右の名前 (スキーマ.表) で引く */
export const TABLES = {
  key: "main.place_key",
  top: "main.place_top",
  near: "main.place_near",
  place: "main.place",
} as const;
export type Tables = Index & { near: ParquetFile[]; place: ParquetFile[] };

/** 読む先を覚えておく時間。Sync のあと、遅くともこれだけたてば新しいバージョンを読む */
const TTL_MS = 5 * 60 * 1000;

/** 応答に載せるバージョン (places_search-日付-ID の頭 8 桁) */
export const versionName = (v: Version): string =>
  `places_search-${v.record.created_at.slice(0, 10).replaceAll("-", "")}-${v.record.id.slice(0, 8)}`;

/** バージョンの表のファイルを開く (フッターを読む)。削除ファイルのある表は、Parquet だけを読むこの Worker では読めないので止める */
export const openTables = async (
  store: Store,
  v: Version,
  cache?: FooterCache,
): Promise<Tables> => {
  const files = async (table: string) => {
    const data = tableFiles(v, table) ?? [];
    if (data.some((f) => f.deletes)) throw new Error(`${table} has deletes`);
    return Promise.all(data.map((f) => openParquet(store, f, { cache })));
  };
  const [key, top, near, place] = await Promise.all([
    files(TABLES.key),
    files(TABLES.top),
    files(TABLES.near),
    files(TABLES.place),
  ]);
  return { key, top, near, place };
};

const loaders = new Map<string, () => Promise<{ version: string; tables: Tables }>>();

/** データセット (handle/name) の FDL のリポジトリの URL */
export const datasetUrl = (dataset: string): string =>
  `https://data.queria.io/datasets/${dataset}/`;

/** 読む先。TTL_MS のあいだ覚え、読み直しに失敗したら前の読む先を使い続ける */
export const loadTables = (
  dataset: string,
  http: HttpOptions,
  cache: FooterCache,
): Promise<{ version: string; tables: Tables }> => {
  let loader = loaders.get(dataset);
  if (!loader) {
    const store = httpStore(datasetUrl(dataset), http);
    loader = refreshing(
      async () => {
        const v = await open(store, "refs/heads/main");
        return { version: versionName(v), tables: await openTables(store, v, cache) };
      },
      TTL_MS,
      { onError: console.error },
    );
    loaders.set(dataset, loader);
  }
  return loader();
};
