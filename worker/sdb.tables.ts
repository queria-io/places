// 索引の表と検索の宣言。本番の sdb.config.ts と、テストの test/index/sdb.config.ts が使う
import { all, exact, prefix } from "static-db-builder/engine/parquet";
import type { Config } from "static-db-builder/config";

import { LISTED_ZOOM, POI_ZOOM } from "./src/nearby.ts";
import { BROAD_ROWS, KEY_LENGTH, MAX_RANGE_ROWS } from "./src/search.ts";

/** ズーム zoom のタイルの番号。src/nearby.ts の cell と同じ式 */
const cell = (zoom: number) => `(
    floor((longitude + 180) / 360 * ${2 ** zoom})::BIGINT * ${2 ** zoom}
    + floor((1 - ln(tan(radians(latitude)) + 1 / cos(radians(latitude))) / pi()) / 2 * ${2 ** zoom})::BIGINT
  )`;

const broad = `
  WITH keys AS (SELECT key, count(*) AS n FROM place_keys GROUP BY key)
  SELECT left(key, length) AS prefix, sum(n)::INTEGER AS matches,
    coalesce(sum(n) FILTER (key = left(key, length)), 0)::INTEGER AS same
  FROM keys, range(1, ${KEY_LENGTH + 1}) AS r(length)
  WHERE length(key) >= length
  GROUP BY 1
  HAVING sum(n) > ${BROAD_ROWS}`;

/** 読みと、データセットのファイル分けに使う列は答えに使わない */
export const keyColumns = "COLUMNS(lambda name: name NOT IN ('reading', 'key_bucket'))";

/** 公開中のデータセットの表から、索引の表を作る SQL */
export const queries = {
  // 列の並びが変わると、SDB は別の索引とみなす。データセットの列の並びによらないよう、答えに使う列を名指しする
  places: `
    SELECT place_id, country, source, source_id, kind, name, name_en, name_zh_hans, name_zh_hant, name_ko,
      address, address_en, reading, local_government_code, longitude, latitude, primary_type, lines, importance,
      phone, websites, brand, industry_code, industry_detail_code, industry_detail_name, opening_hours,
      registry_unlisted, wikidata_id, photo_url, photo_width, photo_height, photo_author, photo_license,
      photo_license_url, photo_source_url
    FROM places`,
  place_keys: `SELECT ${keyColumns} FROM place_keys`,
  prefix_places: "SELECT * EXCLUDE (reading) FROM prefix_places",
  // 前方一致が多い接頭辞と、前方一致する行・キーがちょうど同じ行の数
  broad_prefixes: broad,
  // 前方一致が多い入力と、キーがちょうど同じ行 (チェーンの店など)
  whole_keys: `
    SELECT ${keyColumns} FROM place_keys
    WHERE key IN (SELECT prefix FROM (${broad}) WHERE matches > ${MAX_RANGE_ROWS} AND same BETWEEN 1 AND ${MAX_RANGE_ROWS})`,
  // 店は公的な一覧の場所よりはるかに多いので、小さいタイルに分ける。公的な一覧の場所は負の番号にする
  nearby_places: `
    SELECT * EXCLUDE (cell),
      CASE WHEN source IN ('overture', 'poi') THEN ${cell(POI_ZOOM)} ELSE -1 - ${cell(LISTED_ZOOM)} END AS cell
    FROM nearby_places`,
};

export const indexes = {
  place_keys: { byPrefix: prefix("key", { order: ["importance desc", "place_id"] }) },
  broad_prefixes: { all: all({ order: ["prefix"] }) },
  whole_keys: { byKey: exact("key", { order: ["importance desc", "place_id"] }) },
  prefix_places: { byPrefix: exact("prefix", { order: ["score desc", "place_id"] }) },
  nearby_places: { byCell: exact("cell", { order: ["place_id"] }) },
  places: { byId: exact("place_id") },
} satisfies Config["indexes"];
