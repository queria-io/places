// 応答の形。Queria の API で共通の形 (snake_case・source・{"error":{"code","message"}}) にそろえる
import type { AddressPlace } from "./address";
import type { Place } from "./search";
import { typeLabel } from "./types";

const ABR = "「アドレス・ベース・レジストリ」（デジタル庁）を加工して作成";
/** 駅・施設の所在地 (市区町村) は行政区域データから付ける */
const MUNICIPALITY = "「国土数値情報（行政区域データ）」（国土交通省）を加工して作成";

/**
 * 出典の表示。source (ID の元にした種類) ごとに元のデータセットが決まる。所在地の出典も含める
 * (旧市町村の「現」の市区町村と Overture の施設の所在地はアドレス・ベース・レジストリから付ける)
 */
const ATTRIBUTION_BY_SOURCE: Record<string, readonly string[]> = {
  pref: [ABR],
  city: [ABR],
  town: [ABR],
  former: [
    "「歴史的行政区域データセットβ版」（ROIS-DS人文学オープンデータ共同利用センター）を加工して作成",
    ABR,
  ],
  station: [
    "「国土数値情報（鉄道データ・駅別乗降客数データ）」（国土交通省）を加工して作成",
    MUNICIPALITY,
  ],
  bus: ["「国土数値情報（バス停留所データ）」（国土交通省）を加工して作成", MUNICIPALITY],
  school: ["「国土数値情報（学校データ）」（国土交通省）を加工して作成", MUNICIPALITY],
  medical_net: ["「医療情報ネット オープンデータ」（厚生労働省）を加工して作成", MUNICIPALITY],
  medical: ["「国土数値情報（医療機関データ）」（国土交通省）を加工して作成", MUNICIPALITY],
  public: [
    "「国土数値情報（市区町村役場等及び公的集会施設データ）」（国土交通省）を加工して作成",
    MUNICIPALITY,
  ],
  welfare: ["「国土数値情報（福祉施設データ）」（国土交通省）を加工して作成", MUNICIPALITY],
  care: [
    "「介護サービス情報公表システム」オープンデータ（厚生労働省）を加工して作成",
    MUNICIPALITY,
  ],
  disability: [
    "「障害福祉サービス等情報公表システム」オープンデータ（厚生労働省）を加工して作成",
    MUNICIPALITY,
  ],
  lake: ["「国土数値情報（湖沼データ）」（国土交通省）を加工して作成", MUNICIPALITY],
  evacuation: ["「指定緊急避難場所データ」（国土地理院）を加工して作成", MUNICIPALITY],
  overture: ["Overture Maps Foundation, overturemaps.org", ABR],
  /** Overture に無い店。保健所の営業許可台帳と各社の公式の店舗一覧 (AllThePlaces) から */
  poi: [
    "各自治体の食品営業許可台帳・環境衛生施設台帳と AllThePlaces（alltheplaces.xyz）を Queria が突き合わせた「営業中の店（統合 POI）」を加工して作成",
    ABR,
  ],
  childcare: [
    "東京都福祉局「社会福祉施設等一覧」、東京都内の区市町村の自治体標準オープンデータセット（子育て施設一覧）を加工して作成",
    ABR,
  ],
  public_city: [
    "東京都内の区市町村の自治体標準オープンデータセット（公共施設一覧）を加工して作成",
    ABR,
  ],
  /** ジオコーダーから足した住所の候補 (ID を持たない番地・丁目) */
  address: [ABR],
};

/** 答えに含めた場所の出典。並びは決まった順にする (同じ答えが同じ文字列になるように) */
export const attributionOf = (sources: readonly string[]): string[] => {
  const used = new Set(sources);
  return [
    ...new Set(
      Object.entries(ATTRIBUTION_BY_SOURCE)
        .filter(([s]) => used.has(s))
        .flatMap(([, a]) => a),
    ),
  ];
};

/** データセットの名前。Queria の API で共通の「所有者/名前」の形 */
export const DATASET = "queria/places";

export const sourceOf = (version: string, places: readonly { source: string }[]) => ({
  dataset: DATASET,
  version,
  attribution: attributionOf(places.map((p) => p.source)),
});

/** 名前を返す言語 (BCP 47)。ja のほかは Wikidata の名前で、その言語の名前が無い場所は日本語の名前を返す */
export const LANGUAGES = ["ja", "en", "zh-Hans", "zh-Hant", "ko"] as const;
export type Language = (typeof LANGUAGES)[number];

const NAME_COLUMN = {
  en: "name_en",
  "zh-Hans": "name_zh_hans",
  "zh-Hant": "name_zh_hant",
  ko: "name_ko",
} as const;

/** Accept-Language の言語を、名前を返す言語に当てる。zh は地域 (TW・HK・MO) で繁体字、ほかは簡体字 */
const fromTag = (tag: string): Language | undefined => {
  const t = tag.trim().toLowerCase();
  if (t.startsWith("ja")) return "ja";
  if (t.startsWith("en")) return "en";
  if (t.startsWith("ko")) return "ko";
  if (t.startsWith("zh")) return /hant|-tw|-hk|-mo/.test(t) ? "zh-Hant" : "zh-Hans";
  return undefined;
};

/** 名前を返す言語。language の指定、無ければ Accept-Language の先頭から当たるもの、どれも無ければ en */
export const languageOf = (
  param: Language | undefined,
  acceptLanguage: string | undefined,
): Language =>
  param ??
  (acceptLanguage ?? "")
    .split(",")
    .map((part) => ({ tag: part.split(";")[0], q: Number(/;\s*q=([\d.]+)/.exec(part)?.[1] ?? 1) }))
    .filter((t) => t.q > 0)
    .toSorted((a, b) => b.q - a.q)
    .map((t) => fromTag(t.tag))
    .find((l) => l !== undefined) ??
  "en";

const nameIn = (p: Place | AddressPlace, language: Language): string =>
  (language !== "ja" && "name_en" in p ? p[NAME_COLUMN[language]] : null) ?? p.name;

/** 所在地。en ではローマ字 (無ければ日本語)。中国語・韓国語は漢字の所在地のほうが読めるので日本語のまま */
const addressIn = (p: Place | AddressPlace, language: Language): string | null =>
  (language === "en" && "address_en" in p ? p.address_en : null) ?? p.address;

/** 候補 1 件。地図を動かせるように座標も返す (lat・lng はジオコーダーと同じく平らに置く) */
export const suggestion = (p: Place | AddressPlace, language: Language = "ja") => ({
  place_id: p.place_id,
  name: nameIn(p, language),
  address: addressIn(p, language),
  kind: p.kind,
  type: p.primary_type,
  type_label: typeLabel(p.primary_type),
  lat: p.latitude,
  lng: p.longitude,
});

/** place の行。詳細に使う列 */
export type PlaceRow = Place & {
  country: string;
  source_id: string;
  reading: string | null;
  local_government_code: string | null;
  lines: string | null;
  /** 店と施設の属性。列を足す前の索引では無いので省略できる */
  phone?: string | null;
  websites?: string | null;
  brand?: string | null;
  industry_code?: string | null;
  industry_detail_code?: string | null;
  industry_detail_name?: string | null;
  opening_hours?: string | null;
  wikidata_id?: string | null;
  photo_url?: string | null;
  photo_width?: number | null;
  photo_height?: number | null;
  photo_author?: string | null;
  photo_license?: string | null;
  photo_license_url?: string | null;
  photo_source_url?: string | null;
};

/** Wikimedia Commons の写真。表示するときは作者・ライセンス・元のページを画像の近くに出す */
const photos = (p: PlaceRow) =>
  p.photo_url
    ? [
        {
          url: p.photo_url,
          width: p.photo_width ?? null,
          height: p.photo_height ?? null,
          author: p.photo_author ?? null,
          license: p.photo_license ?? null,
          license_url: p.photo_license_url ?? null,
          source_url: p.photo_source_url ?? null,
        },
      ]
    : [];

/** 1 件の詳細 */
export const detail = (p: PlaceRow, language: Language = "ja") => ({
  ...suggestion(p, language),
  country: p.country,
  source_type: p.source,
  source_id: p.source_id,
  reading: p.reading,
  lg_code: p.local_government_code,
  lines: p.lines ? p.lines.split("・") : null,
  phone: p.phone ?? null,
  websites: p.websites ? p.websites.split(" ") : null,
  brand: p.brand ?? null,
  industry_code: p.industry_code ?? null,
  industry_detail_code: p.industry_detail_code ?? null,
  industry_detail_name: p.industry_detail_name ?? null,
  opening_hours: p.opening_hours ?? null,
  wikidata_id: p.wikidata_id ?? null,
  photos: photos(p),
});

export type ErrorCode =
  | "invalid_request"
  | "invalid_key"
  | "key_suspended"
  | "origin_not_allowed"
  | "not_found"
  | "method_not_allowed"
  | "rate_limited"
  | "internal";

export const errorBody = (code: ErrorCode, message: string) => ({ error: { code, message } });
