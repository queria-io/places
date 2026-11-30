// 索引の置き場。Queria の places_search データセット (FDL のリポジトリ) の refs/heads/main が指すバージョンの
// Parquet を、data.queria.io から HTTP の Range で読む。Sync で main が進めば、デプロイなしで読む先が切り替わる
import {
  type FooterCache,
  type HttpOptions,
  readVersion,
  resolve,
  openParquet,
  type ParquetFile,
  httpStore,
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

/**
 * 表のファイル。使うときに開き (フッターを読む)、開いたものを覚えておく。place_key は key_bucket ごとの
 * ファイルに分けてあり、入力の 1 文字目のファイルだけを開く
 */
export type Tables = Index & {
  near: () => Promise<ParquetFile[]>;
  place: () => Promise<ParquetFile[]>;
};

/** 応答に載せるバージョン (places_search-日付-ID の頭 8 桁) */
export const versionName = (v: Version): string =>
  `places_search-${v.record.created_at.slice(0, 10).replaceAll("-", "")}-${v.record.id.slice(0, 8)}`;

/** 索引を読めなかった (502 internal で返す)。トークンの失効・上限の超過・data.queria.io の障害もここに入る */
export class Unavailable extends Error {}

/** 開いた結果を覚える。失敗は覚えず、次に呼ばれたときに開き直す */
const once = <K, T>(open: (key: K) => Promise<T>): ((key: K) => Promise<T>) => {
  const kept = new Map<K, Promise<T>>();
  return (key) => {
    const hit = kept.get(key);
    if (hit) return hit;
    const value = open(key);
    kept.set(key, value);
    value.catch(() => kept.delete(key));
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

const readers = new Map<string, (waitUntil?: (p: Promise<unknown>) => void) => Promise<Loaded>>();

/** データセット (handle/name) の FDL のリポジトリの URL */
export const datasetUrl = (dataset: string): string =>
  `https://data.queria.io/datasets/${dataset}/`;

/**
 * data.queria.io のデータセットの読み口。読みの失敗は Unavailable にする。
 * 行グループの読みは検索の処理の中で走るので、ここで包まないと上限の超過などが 500 になる
 */
export const datasetStore = (dataset: string, http: HttpOptions): Store => {
  const store = httpStore(datasetUrl(dataset), http);
  const unavailable = (e: unknown): never => {
    throw new Unavailable("索引を読めません", { cause: e });
  };
  return {
    text: (key) => store.text(key).catch(unavailable),
    size: (key) => store.size(key).catch(unavailable),
    range: (key, offset, length) => store.range(key, offset, length).catch(unavailable),
  };
};

/** 開いた索引。バージョンが変わらなければ、開いたファイルをそのまま使う */
export type Loaded = { version: string; tables: Tables };

/**
 * read の結果を覚えて返す。最初の 1 回は read を待ち、そのあとは覚えた結果をすぐ返して、read は裏で走らせる
 * (waitUntil に渡す)。読めたら次の呼び出しからその結果を返し、失敗したら覚えた結果を使い続ける。
 * 裏の read は同時に 1 本だけにする。重ねないので、古い読みが新しい結果を上書きすることもない
 */
export const latest = <T>(read: () => Promise<T>) => {
  let current: Promise<T> | undefined;
  let checking = false;
  return (waitUntil: (p: Promise<unknown>) => void = () => {}): Promise<T> => {
    if (!current) {
      const first = read();
      current = first;
      first.catch(() => {
        if (current === first) current = undefined;
      });
      return first;
    }
    if (!checking) {
      checking = true;
      waitUntil(
        read()
          .then((value) => {
            current = Promise.resolve(value);
          }, console.error)
          .finally(() => {
            checking = false;
          }),
      );
    }
    return current;
  };
};

/** 読む先。refs/heads/main をリクエストごとに裏で読み直し、Sync で main が進めば次のリクエストから新しいバージョンを読む */
export const loadTables = (
  dataset: string,
  http: HttpOptions,
  cache: FooterCache,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Loaded> => {
  let reader = readers.get(dataset);
  if (!reader) {
    const store = datasetStore(dataset, http);
    // 裏の読み直しは refs/heads/main だけを読み、バージョンが変わったときだけバージョンを読んで表を開き直す
    let last: { id: string; loaded: Loaded } | undefined;
    reader = latest(async () => {
      const id = await resolve(store, "refs/heads/main");
      if (last?.id !== id) {
        const v = await readVersion(store, id);
        last = { id, loaded: { version: versionName(v), tables: openTables(store, v, cache) } };
      }
      return last.loaded;
    });
    readers.set(dataset, reader);
  }
  return reader(waitUntil);
};
