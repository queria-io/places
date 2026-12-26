// 座標の周りの場所。nearby_places をタイルの番号 (cell) で読み、距離で並べる。cell の作り方は sdb.tables.ts と同じ
import { distanceKm, type Place } from "./search.ts";
import type { Rows } from "./sdb.generated.ts";
import type { Index } from "./source.ts";
import { LISTED_TYPES, listedFilter, typeFilter } from "./types.ts";

/** 公的な一覧の場所のタイルのズーム。数が少なく、半径 5,000 m まで引くので大きいタイルにする */
export const LISTED_ZOOM = 13;
/** 店 (出典が overture・poi) のタイルのズーム。数が多く、半径 1,000 m までしか引かないので小さいタイルにする */
export const POI_ZOOM = 15;

/** 半径の上限 (m)。POI を含むときは数が多いので小さくする */
export const MAX_RADIUS = 5000;
export const MAX_RADIUS_WITH_POI = 1000;

export type NearbyQuery = {
  center: { longitude: number; latitude: number };
  radius: number;
  types?: readonly string[];
  /** この種類を除く */
  excludeTypes?: readonly string[];
  /** 台帳に載っていない地図データだけの飲食店 (registry_unlisted) も返すか */
  includeUnlisted?: boolean;
  /** 範囲で絞るとき。中心と半径はこの範囲を囲む円にする (bboxCircle) */
  bbox?: Bbox;
  /** 日本標準産業分類のコードで絞るとき。2 桁は中分類、3 桁は小分類、4 桁は細分類 */
  industry?: string;
  /** 名前などで絞るとき */
  match?: (place: Place) => boolean;
  limit: number;
};

/** 範囲 [西端の経度, 南端の緯度, 東端の経度, 北端の緯度] (GeoJSON の bbox と同じ順) */
export type Bbox = readonly [number, number, number, number];

/** 範囲を囲む円。中心は範囲の中央、半径 (m) は中央から角まで */
export const bboxCircle = ([w, s, e, n]: Bbox): {
  center: { longitude: number; latitude: number };
  radius: number;
} => {
  const center = { longitude: (w + e) / 2, latitude: (s + n) / 2 };
  // 経度 1 度の長さは緯度で変わるので、北と南の角のうち遠いほうまでにする
  const corner = Math.max(
    distanceKm(center, { longitude: e, latitude: n }),
    distanceKm(center, { longitude: e, latitude: s }),
  );
  return { center, radius: Math.ceil(corner * 1000) };
};

const inBbox =
  ([w, s, e, n]: Bbox) =>
  (p: { longitude: number; latitude: number }): boolean =>
    p.longitude >= w && p.longitude <= e && p.latitude >= s && p.latitude <= n;

export type Near = Place & { distance: number };

/** 産業分類のコードに当たる。中分類は industry_code、小分類・細分類は industry_detail_code の頭で比べる */
export const inIndustry =
  (code: string) =>
  (p: Rows["nearby_places"]): boolean =>
    code.length === 2
      ? p.industry_code === code
      : (p.industry_detail_code?.startsWith(code) ?? false);

const tileX = (zoom: number, longitude: number) =>
  Math.floor(((longitude + 180) / 360) * 2 ** zoom);
const tileY = (zoom: number, latitude: number) => {
  const r = (latitude * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** zoom);
};

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** nearby_places が持つ場所の緯度の範囲 (models/search/mart/nearby_places.sql)。タイルの番号は極に近いほど細かくなり、極では作れない */
const MAX_LATITUDE = 85;

/** 中心から半径 radius (m) の円を囲む四角にかかる、ズーム zoom のタイルの番号 */
const tilesAround = (zoom: number, { center, radius }: NearbyQuery): number[] => {
  const dLat = radius / 111_320;
  if (Math.abs(center.latitude) - dLat > MAX_LATITUDE) return [];
  const dLng = dLat / Math.cos((center.latitude * Math.PI) / 180);
  const xs = range(tileX(zoom, center.longitude - dLng), tileX(zoom, center.longitude + dLng));
  const ys = range(tileY(zoom, center.latitude + dLat), tileY(zoom, center.latitude - dLat));
  return xs.flatMap((x) => ys.map((y) => x * 2 ** zoom + y));
};

export const withPoi = (types?: readonly string[]): boolean =>
  types === undefined || types.some((t) => !LISTED_TYPES.has(t));

/** 中心から半径 radius (m) の円にかかるタイルの cell。公的な一覧の場所は負、店は 0 以上 */
export const cellsAround = (q: NearbyQuery): number[] => [
  ...tilesAround(LISTED_ZOOM, q).map((tile) => -1 - tile),
  ...(withPoi(q.types) ? tilesAround(POI_ZOOM, q) : []),
];

/** 近い順に返す */
export const nearby = async ({ db }: Index, q: NearbyQuery): Promise<Near[]> => {
  const rows = await db.nearby_places.byCell.many(cellsAround(q).map(BigInt));
  const { industry } = q;
  return rows
    .filter((p) => typeFilter(q.types, q.excludeTypes)(p.primary_type))
    .filter(listedFilter(q.includeUnlisted))
    .filter(q.bbox === undefined ? () => true : inBbox(q.bbox))
    .filter(industry === undefined ? () => true : inIndustry(industry))
    .filter((p) => q.match === undefined || q.match(p))
    .map((p) => ({ ...p, distance: Math.round(distanceKm(q.center, p) * 1000) }))
    .filter((p) => p.distance <= q.radius)
    .toSorted((a, b) => a.distance - b.distance || a.place_id.localeCompare(b.place_id))
    .slice(0, q.limit);
};
