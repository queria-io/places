// 索引の置き場。sdb deploy (sdb.config.ts) が R2 に置いた索引のうち、使用中のバージョンを読む。
// 索引が新しくなれば、デプロイなしで読む先が切り替わる
import { type ClientOptions, createClient, loadManifest } from "static-db-builder/client";

import { type Database, search } from "./sdb.generated.ts";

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

/**
 * データセットのバージョンの名前 (places-<日付>-<ID の頭 8 文字>)。
 * ID は UUID v7 なので、頭の 48 ビットが作った時刻 (ミリ秒) になる
 */
export const versionName = (id: string): string => {
  const created = new Date(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16));
  return `places-${created.toISOString().slice(0, 10).replaceAll("-", "")}-${id.slice(0, 8)}`;
};

/**
 * 索引を開く関数を作る。SDB は使用中のバージョンと前方一致のファイルの一覧を memory に覚え、1 分ごとに確かめ直す。
 * クライアントはリクエストごとに作る。途中の Promise はリクエストの間で使い回さない。Workers では、作ったリクエストが
 * 先に終わると (入力途中の autocomplete の取り消しなど) 決着しないため
 */
export const indexOpener = () => {
  const memory = new Map<string, unknown>();
  let kept: { revision: string | undefined; broad: Index["broad"] } | undefined;
  return async (place: ClientOptions): Promise<Index> => {
    const options = { ...place, memory };
    const manifest = await loadManifest(search, options);
    const db: Database = await createClient(search, { ...options, manifest });
    const { revision, sourceVersion } = manifest;
    const broad = kept && kept.revision === revision ? kept.broad : await broadOf(db);
    kept = { revision, broad };
    return { version: versionName(sourceVersion), db, broad };
  };
};
