// 場所の候補を引く。入力を正規化し (fold.ts)、検索キーの表 (place_keys) を前方一致で読んで並べる。
// 前方一致が多すぎる短い入力は、前もって並べた上位の候補 (prefix_places) を読む。並べ方は DESIGN.md
import { fold } from "./fold.ts";
import type { Index } from "./source.ts";
import { listedFilter, typeFilter } from "./types.ts";

/** 場所の区分 */
export const KINDS = ["prefecture", "city", "former_city", "town", "station", "poi"] as const;

/** 候補 1 件。place_keys・prefix_places の行のうち、答えに使う列 */
export type Place = {
  place_id: string;
  /** 出典 (ID の元にした種類。station・overture など)。出典の表示に使う */
  source: string;
  /** 場所の区分。KINDS のどれか */
  kind: string;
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

export type KeyRow = Place & { key: string; whole: boolean };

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

/** 前方一致がこの行数を超える接頭辞だけを broad_prefixes と prefix_places が持つ (models/search/mart/prefix_places.sql) */
export const BROAD_ROWS = 4096;

/** place_keys を前方一致で読む行数の上限。超える入力は prefix_places を読む */
export const MAX_RANGE_ROWS = 3 * BROAD_ROWS;

/**
 * 検索キーの長さの上限 (文字数)。models/search/mart/place_keys.py の KEY_LENGTH と同じ。キーはこの長さで切ってあるので、
 * 入力の 1 語目も同じ長さで切って引く
 */
export const KEY_LENGTH = 60;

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
  /** place_keys を前方一致で読む行数の上限。超える入力は prefix_places を読む */
  maxRangeRows: number;
  /** 距離 10 倍ごとに引く点 */
  distanceWeight: number;
};

export const AUTOCOMPLETE: Mode = { maxRangeRows: MAX_RANGE_ROWS, distanceWeight: 0.5 };

/**
 * search は近さを強く効かせる (距離 10 倍ごとに 2)。prefix_places は中心を見ずに並べた上位なので、中心があるときは
 * place_keys を多めに読み、中心の近くの候補を落とさないようにする
 */
export const searchMode = (near: boolean): Mode => ({
  maxRangeRows: near ? 10 * BROAD_ROWS : MAX_RANGE_ROWS,
  distanceWeight: 2,
});

/** 入力を語に分けて正規化する。1 つの語で検索キーを前方一致で引き、ほかの語は名前と所在地に含まれるかで絞る */
export const terms = (input: string): string[] =>
  input
    .split(/[\s　]+/)
    .map(fold)
    .filter((t) => t !== "");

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

/** キーを引く語 head と、名前か所在地に含まれるかで絞る残りの語 */
type Split = {
  head: string;
  rest: string[];
  /** 前方一致する place_keys の行数 */
  matches: number;
  /** キーが head とちょうど同じ行数。前方一致が多い語 (broad_prefixes) だけが持つ */
  same: number;
  /** 前方一致する行。前方一致が多い語はまだ読んでいないので無い */
  rows?: KeyRow[];
};

/**
 * キーを引く語の候補を、試す順に返す。前方一致する place_keys の行が少ない語から試す (「新宿 南口」は「南口」から)。
 * 前方一致が多い語は行数だけを broad_prefixes から取り、ほかの語はここで行を読む
 */
export const splits = async (index: Index, input: string): Promise<Split[]> => {
  const words = terms(input);
  const found = await Promise.all(
    words.map(async (word, i) => {
      const head = headOf(word);
      const rest = words.filter((_, j) => j !== i);
      const broad = index.broad.get(head);
      if (broad) return { head, rest, ...broad };
      const rows = await index.db.place_keys.byPrefix(head);
      return { head, rest, rows, matches: rows.length, same: 0 };
    }),
  );
  return found.filter((w) => w.matches > 0).toSorted((a, b) => a.matches - b.matches);
};

/** キーを引く語で前方一致する place_keys の行が、mode の上限を超えるか */
export const tooBroad = ([first]: Split[], mode: Mode): boolean =>
  first !== undefined && first.matches > mode.maxRangeRows;

/** 名前か所在地に入力の語がすべて含まれる */
export const containsAll = (place: Place, input: string): boolean =>
  matchesRest(place, terms(input));

/** 1 つの語でキーを引き、残りの語で絞って点の高い順に返す */
const lookup = async ({ db }: Index, q: Query, mode: Mode, split: Split): Promise<Place[]> => {
  const { head, rest, matches, same } = split;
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
    // 中心の近くの店が入らない。中心があれば、入力とキーがちょうど同じ行 (whole_keys) も読み、近い順に混ぜる
    const [top, sameRows] = await Promise.all([
      db.prefix_places.byPrefix(head),
      q.near && same > 0 && same <= MAX_RANGE_ROWS ? db.whole_keys.byKey(head) : [],
    ]);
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
          ...scoreKeys(sameRows),
        ],
        q.limit,
      );
    }
  }

  return answer(scoreKeys(split.rows ?? (await db.place_keys.byPrefix(head))), q.limit);
};

/**
 * 候補を点の高い順に返す。キーを引いた語で 1 件も無ければ (名前の途中の語だったなど)、次の語で引く。
 * words には、先に splits(index, q.input) を呼んでいればその結果を渡す
 */
export const autocomplete = async (
  index: Index,
  q: Query,
  mode: Mode = AUTOCOMPLETE,
  words?: Split[],
): Promise<Place[]> => {
  const tryFrom = async ([split, ...others]: Split[]): Promise<Place[]> => {
    if (split === undefined) return [];
    const places = await lookup(index, q, mode, split);
    return places.length > 0 || others.length === 0 ? places : tryFrom(others);
  };
  return tryFrom(words ?? (await splits(index, q.input)));
};
