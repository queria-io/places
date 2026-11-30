// 索引の置き場。Queria の places_search データセット (FDL のリポジトリ) の refs/heads/main が指すバージョンの
// Parquet を、data.queria.io から HTTP の Range で読む。Sync で main が進めば、デプロイなしで読む先が切り替わる
import {
  type FooterCache,
  type HttpOptions,
  open,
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

/** 読む先を覚えておく時間。Sync のあと、遅くともこれだけたてば新しいバージョンを読む */
const TTL_MS = 5 * 60 * 1000;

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

/** 応答を待たせずに続ける処理を渡す (Workers の ctx.waitUntil) */
export type WaitUntil = (work: Promise<unknown>) => void;

/**
 * 値を覚え、ttlMs を過ぎたら裏で読み直す。読み直しのあいだも前の値をすぐ返し、リクエストを待たせない。
 * 読み直しに失敗したら前の値を使い続ける。最初の読みに失敗したら覚えず、次に呼ばれたときに読み直す
 */
export const backgroundRefresh = <T>(
  load: () => Promise<T>,
  ttlMs: number,
  now: () => number = Date.now,
) => {
  let kept: { at: number; value: Promise<T> } | null = null;
  let reloading = false;
  return (waitUntil?: WaitUntil): Promise<T> => {
    if (kept === null) {
      const value = load();
      const entry = { at: now(), value };
      kept = entry;
      value.catch(() => {
        if (kept === entry) kept = null;
      });
      return value;
    }
    if (!reloading && now() - kept.at >= ttlMs) {
      reloading = true;
      const work = load()
        .then((value) => {
          kept = { at: now(), value: Promise.resolve(value) };
        })
        .catch((error: unknown) => {
          console.error(error);
          if (kept) kept = { at: now(), value: kept.value };
        })
        .finally(() => {
          reloading = false;
        });
      waitUntil?.(work);
    }
    return kept.value;
  };
};

const loaders = new Map<string, (waitUntil?: WaitUntil) => Promise<Loaded>>();

type Loaded = { version: string; tables: Tables };

/** 読む先。TTL_MS ごとに裏で読み直し、Sync で main が進めば新しいバージョンに切り替える */
export const loadTables = (
  dataset: string,
  http: HttpOptions,
  cache: FooterCache,
  waitUntil?: WaitUntil,
): Promise<Loaded> => {
  let loader = loaders.get(dataset);
  if (!loader) {
    const store = datasetStore(dataset, http);
    // バージョンが変わらなければ、開いたファイルをそのまま使う
    let last: Loaded | undefined;
    loader = backgroundRefresh(async () => {
      const v = await open(store, "refs/heads/main");
      const version = versionName(v);
      if (last?.version !== version) last = { version, tables: openTables(store, v, cache) };
      return last;
    }, TTL_MS);
    loaders.set(dataset, loader);
  }
  return loader(waitUntil);
};
