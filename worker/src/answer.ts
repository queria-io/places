// 応答の形。Queria の API で共通の形 (snake_case・source・{"error":{"code","message"}}) にそろえる
import type { Place } from "./search";

/** 出典の表示。ID の頭 (種類) ごとに元のデータセットが決まる */
const ATTRIBUTION_BY_PREFIX: Record<string, string> = {
  pref: "「アドレス・ベース・レジストリ」（デジタル庁）を加工して作成",
  city: "「アドレス・ベース・レジストリ」（デジタル庁）を加工して作成",
  town: "「アドレス・ベース・レジストリ」（デジタル庁）を加工して作成",
  former:
    "「歴史的行政区域データセットβ版」（ROIS-DS人文学オープンデータ共同利用センター）を加工して作成",
  station: "「国土数値情報（鉄道データ・駅別乗降客数データ）」（国土交通省）を加工して作成",
  bus: "「国土数値情報（バス停留所データ）」（国土交通省）を加工して作成",
  school: "「国土数値情報（学校データ）」（国土交通省）を加工して作成",
  medical: "「国土数値情報（医療機関データ）」（国土交通省）を加工して作成",
  public: "「国土数値情報（市区町村役場等及び公的集会施設データ）」（国土交通省）を加工して作成",
  welfare: "「国土数値情報（福祉施設データ）」（国土交通省）を加工して作成",
  lake: "「国土数値情報（湖沼データ）」（国土交通省）を加工して作成",
  evacuation: "「指定緊急避難場所データ」（国土地理院）を加工して作成",
  poi: "© OpenStreetMap contributors, Overture Maps Foundation",
};

/** 駅・施設の所在地 (市区町村) は行政区域データから付ける */
const MUNICIPALITY = "「国土数値情報（行政区域データ）」（国土交通省）を加工して作成";

const prefixOf = (placeId: string): string => placeId.slice(0, placeId.indexOf("-"));

/** 答えに含めた場所の出典。並びは決まった順にする (同じ答えが同じ文字列になるように) */
export const attributionOf = (placeIds: readonly string[]): string[] => {
  const prefixes = new Set(placeIds.map(prefixOf));
  const located = [...prefixes].some((p) => !["pref", "city", "town", "former", "poi"].includes(p));
  return [
    ...new Set([
      ...Object.entries(ATTRIBUTION_BY_PREFIX)
        .filter(([p]) => prefixes.has(p))
        .map(([, a]) => a),
      ...(located ? [MUNICIPALITY] : []),
    ]),
  ];
};

export const DATASET = "places_search";

export const sourceOf = (version: string, placeIds: readonly string[]) => ({
  dataset: DATASET,
  version,
  attribution: attributionOf(placeIds),
});

/** 候補 1 件。地図を動かせるように座標も返す */
export const suggestion = (p: Place) => ({
  place_id: p.place_id,
  name: p.name,
  address: p.address,
  kind: p.kind,
  type: p.primary_type,
  location: { lat: p.lat, lng: p.lng },
});

/** place の行。詳細に使う列 */
export type PlaceRow = Place & {
  reading: string | null;
  lg_code: string | null;
  lines: string | null;
  source_url: string;
};

/** 1 件の詳細 */
export const detail = (p: PlaceRow) => ({
  ...suggestion(p),
  reading: p.reading,
  lg_code: p.lg_code,
  lines: p.lines ? p.lines.split("・") : null,
  source_url: p.source_url,
});

export type ErrorCode =
  | "invalid_request"
  | "not_found"
  | "rate_limited"
  | "unavailable"
  | "internal";

export const errorBody = (code: ErrorCode, message: string) => ({ error: { code, message } });
