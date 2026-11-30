// 座標の周りの場所。place_near をタイルの番号 (cell) で読み、距離で並べる。cell の作り方は
// models/main/mart/place_near.sql と同じ
import { type ParquetFile, readWhere } from "@queria-io/fdl-js";

import { distanceKm, distinctPlaces, type Place, PLACE_COLUMNS } from "./search";

const ZOOM = 14;
const TILES = 2 ** ZOOM;
/** POI (Overture) の cell に足す値。公的な一覧の場所の後ろにまとめてある */
const POI_OFFSET = 2 ** 28;

/** 公的な一覧から作った場所の種類。これだけに絞った問い合わせは POI を読まない */
export const LISTED_TYPES: ReadonlySet<string> = new Set([
  "administrative_area_level_1",
  "locality",
  "former_locality",
  "sublocality",
  "train_station",
  "bus_stop",
  "university",
  "school",
  "hospital",
  "dentist",
  "doctor",
  "community_center",
  "city_hall",
  "welfare_facility",
  "evacuation_site",
  "natural_feature",
]);

/** 半径の上限 (m)。POI を含むときは数が多いので小さくする */
export const MAX_RADIUS = 5000;
export const MAX_RADIUS_WITH_POI = 1000;

export type NearbyQuery = {
  center: { lng: number; lat: number };
  radius: number;
  types?: readonly string[];
  /** 名前などで絞るとき */
  match?: (place: Place) => boolean;
  limit: number;
};

export type Near = Place & { distance_m: number };

const tileX = (lng: number) => Math.floor(((lng + 180) / 360) * TILES);
const tileY = (lat: number) => {
  const r = (lat * Math.PI) / 180;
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
  const dLng = dLat / Math.cos((q.center.lat * Math.PI) / 180);
  const [x0, x1] = [tileX(q.center.lng - dLng), tileX(q.center.lng + dLng)];
  const [y0, y1] = [tileY(q.center.lat + dLat), tileY(q.center.lat - dLat)];
  const listed = Array.from({ length: x1 - x0 + 1 }, (_, i) =>
    Array.from({ length: y1 - y0 + 1 }, (_, j) => morton(x0 + i, y0 + j)),
  ).flat();
  return withPoi(q.types) ? [...listed, ...listed.map((c) => c + POI_OFFSET)] : listed;
};

/** 近い順に返す */
export const nearby = async (files: ParquetFile[], q: NearbyQuery): Promise<Near[]> => {
  const rows = (
    await Promise.all(
      files.map((f) => readWhere<Place>(f, "cell", { in: cellsAround(q) }, PLACE_COLUMNS)),
    )
  ).flat();
  const sorted = rows
    .filter((p) => q.types === undefined || q.types.includes(p.primary_type))
    .filter((p) => q.match === undefined || q.match(p))
    .map((p) => ({ ...p, distance_m: Math.round(distanceKm(q.center, p) * 1000) }))
    .filter((p) => p.distance_m <= q.radius)
    .toSorted((a, b) => a.distance_m - b.distance_m || a.place_id.localeCompare(b.place_id));
  return distinctPlaces(sorted.slice(0, q.limit * 4)).slice(0, q.limit);
};
