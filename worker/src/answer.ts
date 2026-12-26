// 応答の形。Queria の API で共通の形 (snake_case・source・{"error":{"code","message"}}) にそろえる
import type { Rows } from "./sdb.generated";
import { KINDS, type Place } from "./search";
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
  /** Overture と公的な一覧に無い、日本語版ウィキペディアに記事のある場所 */
  wikidata: ["Wikidata", ABR],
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

/** 出典。attribution は表示する 1 つの文 (Queria の API で共通) */
export const sourceOf = (version: string, places: readonly { source: string }[]) => ({
  dataset: DATASET,
  version,
  attribution: attributionOf(places.map((p) => p.source)).join(" / "),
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

const nameIn = (p: Place, language: Language): string =>
  (language !== "ja" ? p[NAME_COLUMN[language]] : null) ?? p.name;

/** 所在地。en ではローマ字 (無ければ日本語)。中国語・韓国語は漢字の所在地のほうが読めるので日本語のまま */
const addressIn = (p: Place, language: Language): string | null =>
  (language === "en" ? p.address_en : null) ?? p.address;

const kindOf = (p: Place): (typeof KINDS)[number] => {
  const kind = KINDS.find((k) => k === p.kind);
  if (kind === undefined) throw new Error(`unknown kind ${p.kind}`);
  return kind;
};

/** 候補 1 件。地図を動かせるように座標も返す (latitude・longitude はジオコーダーと同じく平らに置く) */
export const suggestion = (p: Place, language: Language = "ja") => ({
  place_id: p.place_id,
  name: nameIn(p, language),
  address: addressIn(p, language),
  kind: kindOf(p),
  type: p.primary_type,
  type_label: typeLabel(p.primary_type),
  latitude: p.latitude,
  longitude: p.longitude,
});

export type PlaceRow = Rows["places"];

/** Wikimedia Commons の写真。表示するときは作者・ライセンス・元のページを画像の近くに出す */
const photos = (p: PlaceRow) =>
  p.photo_url
    ? [
        {
          url: p.photo_url,
          width: p.photo_width,
          height: p.photo_height,
          author: p.photo_author,
          license: p.photo_license,
          license_url: p.photo_license_url,
          source_url: p.photo_source_url,
        },
      ]
    : null;

export const DETAIL_GROUPS = [
  "contact",
  "identifiers",
  "industry",
  "lines",
  "photos",
  "wikidata",
] as const;
export type DetailGroup = (typeof DETAIL_GROUPS)[number];

/** ほかのデータでの ID の種類。models/search/mart/place_identifiers.sql の id_type と同じ */
export const ID_TYPES = [
  "alltheplaces",
  "foursquare",
  "geonames",
  "iso_3166_2",
  "jp.local_government_code",
  "jp.school_code",
  "jp.station_group_code",
  "osm_relation",
  "overture",
  "wikidata",
] as const;

type Identifier = Pick<Rows["place_identifiers"], "id_type" | "id_value">;

/** 場所の ID ごとの、ほかのデータでの ID */
export type Identifiers = ReadonlyMap<string, readonly Identifier[]>;

const identifiersOf = (p: PlaceRow, identifiers: Identifiers) =>
  identifiers.get(p.place_id)?.map(({ id_type, id_value }) => ({ id_type, id_value })) ?? null;

/** 1 件の詳細 */
export const detail = (
  p: PlaceRow,
  language: Language,
  include: readonly DetailGroup[],
  identifiers: Identifiers,
) => ({
  ...suggestion(p, language),
  country: p.country,
  source_type: p.source,
  source_id: p.source_id,
  reading: p.reading,
  local_government_code: p.local_government_code,
  ...(include.includes("contact") && {
    phone: p.phone,
    websites: p.websites ? p.websites.split(" ") : null,
    opening_hours: p.opening_hours,
  }),
  ...(include.includes("identifiers") && { identifiers: identifiersOf(p, identifiers) }),
  ...(include.includes("industry") && {
    brand: p.brand,
    industry_code: p.industry_code,
    industry_detail_code: p.industry_detail_code,
    industry_detail_name: p.industry_detail_name,
  }),
  ...(include.includes("lines") && { lines: p.lines ? p.lines.split("・") : null }),
  ...(include.includes("photos") && { photos: photos(p) }),
  ...(include.includes("wikidata") && { wikidata_id: p.wikidata_id }),
});

export const placeResponse = (
  p: PlaceRow,
  language: Language,
  version: string,
  include: readonly DetailGroup[],
  identifiers: Identifiers,
) => ({
  place: detail(p, language, include, identifiers),
  source: sourceOf(version, [p]),
});

/** まとめて引くときの、無い ID の要素 */
export const notFoundItem = () => ({
  error: { code: "not_found", message: "No place has this ID" },
});
