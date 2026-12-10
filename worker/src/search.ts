// 場所の候補を引く。入力を正規化し (fold.ts)、検索キーの表 (place_keys) を前方一致で読んで並べる。
// 前方一致が多すぎる短い入力は、前もって並べた上位の候補 (prefix_places) を読む。並べ方は DESIGN.md
import { type Condition, type ParquetFile, readWhere, rowRangesFor } from "@queria-io/fdl";

import { fold } from "./fold";
import { listedFilter, typeFilter } from "./types";

/** 候補 1 件。place_keys・prefix_places の行のうち、答えに使う列 */
export type Place = {
  place_id: string;
  /** 出典 (ID の元にした種類。station・overture など)。出典の表示に使う */
  source: string;
  kind: "prefecture" | "city" | "former_city" | "town" | "station" | "poi";
  name: string;
  /** 英語・中国語 (簡体字・繁体字)・韓国語の名前 (Wikidata)。列を足す前の索引には無い */
  name_en?: string | null;
  name_zh_hans?: string | null;
  name_zh_hant?: string | null;
  name_ko?: string | null;
  address: string | null;
  /** 所在地のローマ字。列を足す前の索引には無い */
  address_en?: string | null;
  longitude: number;
  latitude: number;
  primary_type: string;
  importance: number;
  /**
   * 食品営業許可の台帳がある市区町村で、台帳に載っていない地図データだけの飲食店。既定で返さない。
   * 列を足す前の索引には無い
   */
  registry_unlisted?: boolean | null;
};

/** 日本語でない名前の列 */
export const OTHER_NAME_COLUMNS = ["name_en", "name_zh_hans", "name_zh_hant", "name_ko"] as const;

type KeyRow = Place & { key: string; whole: boolean };

/** 索引のファイル。使うときに開く。place_keys は key_bucket (keyBucket) ごとのファイルに分けてある */
export type Index = {
  key: (bucket: number) => Promise<ParquetFile[]>;
  top: () => Promise<ParquetFile[]>;
};

export type Query = {
  input: string;
  /** 近い場所を先に並べる中心 (地図の中心など) */
  near?: { longitude: number; latitude: number };
  /** primary_type がこのどれかの候補だけを返す */
  types?: readonly string[];
  /** primary_type がこのどれかの候補を除く */
  excludeTypes?: readonly string[];
  /** 台帳に載っていない地図データだけの飲食店 (registry_unlisted) も返すか */
  includeUnlisted?: boolean;
  limit: number;
};

export const PLACE_COLUMNS = [
  "place_id",
  "source",
  "kind",
  "name",
  ...OTHER_NAME_COLUMNS,
  "address",
  "address_en",
  "longitude",
  "latitude",
  "primary_type",
  "importance",
  "registry_unlisted",
];

/**
 * place_keys を範囲で読む行数の上限。超える入力は prefix_places を読む。prefix_places に入る接頭辞は前方一致が
 * 4,096 行 (place_keys の行グループ 1 つ) を超えるものなので、行グループ 3 つ分までは place_keys を読む
 */
const MAX_RANGE_ROWS = 3 * 4096;

/**
 * 検索キーの長さの上限 (文字数)。models/search/mart/place_keys.py の KEY_LENGTH と同じ。キーはこの長さで切ってあるので、
 * 入力の 1 語目も同じ長さで切って引く
 */
const KEY_LENGTH = 60;

/** place_keys のファイルの数。models/search/mart/place_keys.py の KEY_BUCKETS と同じ */
const KEY_BUCKETS = 64;

/** キーが入る place_keys のファイル (key_bucket)。キーの 1 文字目のコードポイントを KEY_BUCKETS で割った余り */
export const keyBucket = (key: string): number => (key.codePointAt(0) ?? 0) % KEY_BUCKETS;

/** 2 点の距離 (km)。並べる重みにだけ使うので、近似 (正距円筒) でよい */
export const distanceKm = (
  a: { longitude: number; latitude: number },
  b: { longitude: number; latitude: number },
): number => {
  const x =
    (a.longitude - b.longitude) * Math.cos(((a.latitude + b.latitude) / 2) * (Math.PI / 180));
  return Math.hypot(x, a.latitude - b.latitude) * 111.32;
};

/**
 * 並べる点。importance (人口・乗降客数の常用対数など) に、名前が入力と完全に一致すれば 1 を足す。
 * 中心があれば、距離 1 km・10 km・100 km ごとに 0.5 ずつ引く
 */
export const score = (importance: number, exact: boolean, km?: number, weight = 0.5): number =>
  importance + (exact ? 1 : 0) - (km === undefined ? 0 : weight * Math.log10(1 + km));

/** 引き方。autocomplete と search で、読む量の上限と距離の重みだけが違う */
export type Mode = {
  /** place_keys を範囲で読む行数の上限。超える入力は prefix_places を読む */
  maxRangeRows: number;
  /** 距離 10 倍ごとに引く点 */
  distanceWeight: number;
};

export const AUTOCOMPLETE: Mode = { maxRangeRows: MAX_RANGE_ROWS, distanceWeight: 0.5 };

/**
 * search は近さを強く効かせる (距離 10 倍ごとに 2)。prefix_places は中心を見ずに並べた上位なので、中心があるときは
 * place_keys を行グループ 10 個分まで読み、中心の近くの候補を落とさないようにする
 */
export const searchMode = (near: boolean): Mode => ({
  maxRangeRows: near ? 10 * 4096 : MAX_RANGE_ROWS,
  distanceWeight: 2,
});

/** 入力を語に分けて正規化する。1 つの語で検索キーを前方一致で引き、ほかの語は名前と所在地に含まれるかで絞る */
export const terms = (input: string): string[] =>
  input
    .split(/[\s　]+/)
    .map(fold)
    .filter((t) => t !== "");

const rangeRows = (files: ParquetFile[], condition: Condition): number =>
  files.reduce(
    (n, f) =>
      n + rowRangesFor(f.metadata, "key", condition).reduce((m, r) => m + r.rowEnd - r.rowStart, 0),
    0,
  );

const readAll = async <T>(
  files: ParquetFile[],
  column: string,
  condition: Condition,
  columns: string[],
): Promise<T[]> =>
  (
    await Promise.all(files.map((f) => readWhere<T>(f, column, condition, present(f, columns))))
  ).flat();

type Scored = { place: Place; score: number };

/** 同じ場所が複数のキーで当たったら、点の高いほうを残す */
const best = (rows: Scored[]): Scored[] =>
  [
    ...rows
      .reduce((m, r) => {
        const seen = m.get(r.place.place_id);
        if (!seen || seen.score < r.score) m.set(r.place.place_id, r);
        return m;
      }, new Map<string, Scored>())
      .values(),
  ].toSorted((a, b) => b.score - a.score || a.place.place_id.localeCompare(b.place.place_id));

/** 点の高い順に limit 件。別の出典が重ねて持つ場所は、ビルドで索引から外してある (same_places) */
const answer = (rows: Scored[], limit: number): Place[] =>
  best(rows)
    .slice(0, limit)
    .map((r) => r.place);

/** ファイルにある列だけにする。列を足す前の索引も読めるように */
export const present = (f: ParquetFile, columns: string[]): string[] =>
  f.columns ? columns.filter((c) => f.columns?.some((t) => t.name === c)) : columns;

/** 2 語目以降がすべて名前 (どの言語でも) か所在地に含まれる */
const matchesRest = (place: Place, rest: string[]): boolean => {
  const names = OTHER_NAME_COLUMNS.map((c) => place[c] ?? "").join(" ");
  const text = fold(place.name + names + (place.address ?? "") + (place.address_en ?? ""));
  return rest.every((t) => text.includes(t));
};

const keep = (q: Query, rest: string[]) => (place: Place) =>
  typeFilter(q.types, q.excludeTypes)(place.primary_type) &&
  listedFilter(q.includeUnlisted)(place) &&
  matchesRest(place, rest);

/** 行から答えに使う列だけを取る */
const placeOf = (r: Place): Place => ({
  place_id: r.place_id,
  source: r.source,
  kind: r.kind,
  name: r.name,
  name_en: r.name_en ?? null,
  name_zh_hans: r.name_zh_hans ?? null,
  name_zh_hant: r.name_zh_hant ?? null,
  name_ko: r.name_ko ?? null,
  address: r.address,
  address_en: r.address_en ?? null,
  longitude: r.longitude,
  latitude: r.latitude,
  primary_type: r.primary_type,
  importance: r.importance,
});

const headOf = (term: string): string => Array.from(term).slice(0, KEY_LENGTH).join("");

type Split = { head: string; files: ParquetFile[]; rows: number; rest: string[] };

/**
 * キーを引く語と、名前か所在地に含まれるかで絞る残りの語の組を、試す順に返す。前方一致する place_keys の行が
 * 少ない語から試す (「新宿 南口」は「南口」から)。行数は行グループの単位で数えるので、同じ行グループに入る語は
 * 入力の順にする
 */
const splits = async (index: Index, input: string): Promise<Split[]> => {
  const words = terms(input);
  const found = await Promise.all(
    words.map(async (t, i) => {
      const head = headOf(t);
      const files = await index.key(keyBucket(head));
      return { head, files, i, rows: rangeRows(files, { prefix: head }) };
    }),
  );
  return found
    .filter((w) => w.rows > 0)
    .toSorted((a, b) => a.rows - b.rows || a.i - b.i)
    .map(({ head, files, rows, i }) => ({
      head,
      files,
      rows,
      rest: words.filter((_, j) => j !== i),
    }));
};

/** キーを引く語で前方一致する place_keys の行が、mode の上限を超えるか */
export const tooBroad = async (index: Index, input: string, mode: Mode): Promise<boolean> =>
  ((await splits(index, input))[0]?.rows ?? 0) > mode.maxRangeRows;

/** 名前か所在地に入力の語がすべて含まれる */
export const containsAll = (place: Place, input: string): boolean =>
  matchesRest(place, terms(input));

/** 1 つの語でキーを引き、残りの語で絞って点の高い順に返す */
const lookup = async (index: Index, q: Query, mode: Mode, words: Split): Promise<Place[]> => {
  const { head, files, rows: matches, rest } = words;
  const km = (p: Place) => (q.near ? distanceKm(q.near, p) : undefined);
  const filter = keep(q, rest);

  const scoreKeys = (rows: KeyRow[]): Scored[] =>
    rows
      .filter((r) => filter(r))
      .map((r) => ({
        place: placeOf(r),
        score: score(r.importance, r.whole && r.key === head, km(r), mode.distanceWeight),
      }));

  // prefix_places は前方一致が多い接頭辞をキーの長さまで持つ。公的な一覧の種類ごとの上位も持つので、駅などに絞っても読める
  if (matches > mode.maxRangeRows) {
    // prefix_places は中心を見ずに並べた上位 20 件なので、全国に同じ名前の店が多いチェーン (「スタバ」) では、
    // 中心の近くの店が入らない。中心があれば、入力とキーがちょうど同じ行も読み、近い順に混ぜる
    const [top, exactRows] = await Promise.all([
      index
        .top()
        .then((f) =>
          readAll<Place & { score: number }>(f, "prefix", head, [...PLACE_COLUMNS, "score"]),
        ),
      q.near && rangeRows(files, head) <= MAX_RANGE_ROWS
        ? readAll<KeyRow>(files, "key", head, ["key", "whole", ...PLACE_COLUMNS])
        : Promise.resolve([]),
    ]);
    const exact = scoreKeys(exactRows);
    // prefix_places に無い接頭辞は、キーがちょうど同じ行だけで答えず、前方一致で読み直す
    if (top.length > 0) {
      return answer(
        [
          ...top
            .filter(filter)
            // prefix_places の score は完全一致の分まで足してある。中心からの距離の分だけ引き直す
            .map((r) => ({
              place: placeOf(r),
              score: score(r.score, false, km(r), mode.distanceWeight),
            })),
          ...exact,
        ],
        q.limit,
      );
    }
  }

  return answer(
    scoreKeys(
      await readAll<KeyRow>(files, "key", { prefix: head }, ["key", "whole", ...PLACE_COLUMNS]),
    ),
    q.limit,
  );
};

/** 候補を点の高い順に返す。キーを引いた語で 1 件も無ければ (名前の途中の語だったなど)、次の語で引く */
export const autocomplete = async (
  index: Index,
  q: Query,
  mode: Mode = AUTOCOMPLETE,
): Promise<Place[]> => {
  const tryFrom = async ([words, ...others]: Split[]): Promise<Place[]> => {
    if (words === undefined) return [];
    const places = await lookup(index, q, mode, words);
    return places.length > 0 || others.length === 0 ? places : tryFrom(others);
  };
  return tryFrom(await splits(index, q.input));
};
