// 場所の種類 (type) の一覧。reference/types.json が正で、索引を作る places.sql も同じファイルを読む。
// 店・施設は Overture の basic_category、行政区画・バス停・避難場所などは Queria が足した種類
import TYPES from "../../reference/types.json" with { type: "json" };

export type PlaceType = {
  type: string;
  label: string;
  defined_by: string;
  listed: boolean;
  unattended: boolean;
  description: string | null;
};

export const PLACE_TYPES: readonly PlaceType[] = TYPES;

const LABELS: ReadonlyMap<string, string> = new Map(PLACE_TYPES.map((t) => [t.type, t.label]));

/** 種類の表示名。一覧に無い種類は type をそのまま返す */
export const typeLabel = (type: string): string => LABELS.get(type) ?? type;

/** 一覧にある種類だけを、重ねずに返す */
export const knownTypes = (types: readonly string[]): string[] =>
  [...new Set(types)].filter((t) => LABELS.has(t));

/** 公的な一覧から作った場所だけが持つ種類。これだけに絞った問い合わせは POI を読まない */
export const LISTED_TYPES: ReadonlySet<string> = new Set(
  PLACE_TYPES.filter((t) => t.listed).map((t) => t.type),
);

/** 人のいない設備 (自動販売機・ATM・駐車場など) の種類。type で名指ししたときだけ返す */
export const UNATTENDED_TYPES: ReadonlySet<string> = new Set(
  PLACE_TYPES.filter((t) => t.unattended).map((t) => t.type),
);

/** 台帳に載っていない地図データだけの飲食店 (registry_unlisted) は、include_unlisted のときだけ通す */
export const listedFilter =
  (includeUnlisted?: boolean) =>
  (place: { registry_unlisted: boolean }): boolean =>
    includeUnlisted === true || !place.registry_unlisted;

/** type で選び exclude_type で除く。type が無ければ人のいない設備のほかをすべて通す */
export const typeFilter =
  (types?: readonly string[], exclude?: readonly string[]) =>
  (type: string): boolean =>
    (types === undefined ? !UNATTENDED_TYPES.has(type) : types.includes(type)) &&
    !(exclude?.includes(type) ?? false);
