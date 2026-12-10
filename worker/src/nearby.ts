// 座標の周りの場所。nearby_places をタイルの番号 (cell) で読み、距離で並べる。cell の作り方は
// models/search/mart/nearby_places.sql と同じ
import { type ParquetFile, readWhere } from "@queria-io/fdl";

import { distanceKm, type Place, PLACE_COLUMNS, present } from "./search";
import { LISTED_TYPES, listedFilter, typeFilter } from "./types";

const ZOOM = 14;
const TILES = 2 ** ZOOM;
/** POI (Overture) の cell に足す値。公的な一覧の場所の後ろにまとめてある */
const POI_OFFSET = 2 ** 28;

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

export type Near = Place & { distance_m: number };

type NearRow = Place & { industry_code: string | null; industry_detail_code: string | null };

const INDUSTRY_COLUMNS = ["industry_code", "industry_detail_code"];

/** 産業分類のコードに当たる。中分類は industry_code、小分類・細分類は industry_detail_code の頭で比べる */
export const inIndustry =
  (code: string) =>
  (p: NearRow): boolean =>
    code.length === 2
      ? p.industry_code === code
      : (p.industry_detail_code?.startsWith(code) ?? false);

const tileX = (longitude: number) => Math.floor(((longitude + 180) / 360) * TILES);
const tileY = (latitude: number) => {
  const r = (latitude * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TILES);
};

/** x と y のビットを交互に並べる (Z 順)。x が偶数のビット */
export const morton = (x: number, y: number): number =>
  Array.from(
    { length: ZOOM },
    (_, i) => (((x >> i) & 1) << (2 * i)) + (((y >> i) & 1) << (2 * i + 1)),
  ).reduce((a, b) => a + b, 0);

export const withPoi = (types?: readonly string[]): boolean =>
  types === undefined || types.some((t) => !LISTED_TYPES.has(t));

/** 中心から半径 radius (m) の円にかかるタイルの cell */
export const cellsAround = (q: NearbyQuery): number[] => {
  const dLat = q.radius / 111_320;
  const dLng = dLat / Math.cos((q.center.latitude * Math.PI) / 180);
  const [x0, x1] = [tileX(q.center.longitude - dLng), tileX(q.center.longitude + dLng)];
  const [y0, y1] = [tileY(q.center.latitude + dLat), tileY(q.center.latitude - dLat)];
  const listed = Array.from({ length: x1 - x0 + 1 }, (_, i) =>
    Array.from({ length: y1 - y0 + 1 }, (_, j) => morton(x0 + i, y0 + j)),
  ).flat();
  return withPoi(q.types) ? [...listed, ...listed.map((c) => c + POI_OFFSET)] : listed;
};

/** 近い順に返す */
export const nearby = async (files: ParquetFile[], q: NearbyQuery): Promise<Near[]> => {
  const columns =
    q.industry === undefined ? PLACE_COLUMNS : [...PLACE_COLUMNS, ...INDUSTRY_COLUMNS];
  const rows = (
    await Promise.all(
      files.map((f) => readWhere<NearRow>(f, "cell", { in: cellsAround(q) }, present(f, columns))),
    )
  ).flat();
  const { industry } = q;
  // 列を足す前の索引は産業分類の列を持たない。黙って 0 件を返さず、索引を読めないとして返す
  if (industry !== undefined && rows.some((p) => !("industry_code" in p))) {
    throw new Error("nearby_places に産業分類の列がありません");
  }
  return rows
    .filter((p) => typeFilter(q.types, q.excludeTypes)(p.primary_type))
    .filter(listedFilter(q.includeUnlisted))
    .filter(q.bbox === undefined ? () => true : inBbox(q.bbox))
    .filter(industry === undefined ? () => true : inIndustry(industry))
    .filter((p) => q.match === undefined || q.match(p))
    .map((p) => ({ ...p, distance_m: Math.round(distanceKm(q.center, p) * 1000) }))
    .filter((p) => p.distance_m <= q.radius)
    .toSorted((a, b) => a.distance_m - b.distance_m || a.place_id.localeCompare(b.place_id))
    .slice(0, q.limit);
};
