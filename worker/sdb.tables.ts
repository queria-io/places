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

/** 前方一致が rows 行を超える接頭辞と、前方一致する行・キーがちょうど同じ行の数 */
const broad = (rows: number) => `
  WITH keys AS (SELECT key, count(*) AS n FROM place_keys GROUP BY key)
  SELECT left(key, length) AS prefix, sum(n)::INTEGER AS matches,
    coalesce(sum(n) FILTER (key = left(key, length)), 0)::INTEGER AS same
  FROM keys, range(1, ${KEY_LENGTH + 1}) AS r(length)
  WHERE length(key) >= length
  GROUP BY 1
  HAVING sum(n) > ${rows}`;

/** 前方一致が place_keys を読む上限を超える接頭辞と種類の組ごとの、上位の件数 */
const TYPE_TOP = 20;

/**
 * 前方一致が rows 行を超える接頭辞の、種類ごとの上位。点は models/search/mart/prefix_places.sql と同じ。
 * 種類を名指ししたときだけ読むので、人のいない設備も入れる
 */
export const prefixTypePlaces = (rows: number) => `
  WITH prefixes AS (SELECT prefix FROM (${broad(rows)})),
  heads AS (
    SELECT k.*, left(k.key, n.length) AS head
    FROM place_keys AS k, (SELECT DISTINCT length(prefix) AS length FROM prefixes) AS n
    WHERE length(k.key) >= n.length AND NOT k.registry_unlisted
  ),
  matched AS (
    SELECT p.prefix, k.primary_type, k.place_id,
      max(k.importance + CASE WHEN k.whole AND k.key = p.prefix THEN 1 ELSE 0 END) AS score
    FROM heads AS k JOIN prefixes AS p ON p.prefix = k.head
    GROUP BY ALL
  ),
  top AS (
    SELECT * FROM matched
    QUALIFY row_number() OVER (PARTITION BY prefix, primary_type ORDER BY score DESC, place_id) <= ${TYPE_TOP}
  ),
  found AS (
    SELECT place_id, source, kind, name, name_en, name_zh_hans, name_zh_hant, name_ko, address, address_en,
      longitude, latitude, primary_type, importance, registry_unlisted
    FROM places WHERE place_id IN (SELECT place_id FROM top)
  )
  SELECT t.prefix || ' ' || t.primary_type AS prefix_type, f.*, t.score
  FROM top AS t JOIN found AS f USING (place_id)`;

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
  place_id_successors: "SELECT previous_place_id, place_id FROM place_id_successors",
  // 種類の名前は空白を含まないので、種類と ID を空白でつなげば組ごとに 1 つの値になる
  place_identifiers: `
    SELECT id_type || ' ' || id_value AS identifier, place_id, id_type, id_value FROM place_identifiers`,
  place_keys: `SELECT ${keyColumns} FROM place_keys`,
  prefix_places: "SELECT * EXCLUDE (reading) FROM prefix_places",
  prefix_type_places: prefixTypePlaces(MAX_RANGE_ROWS),
  broad_prefixes: broad(BROAD_ROWS),
  // 前方一致が多い入力と、キーがちょうど同じ行 (チェーンの店など)
  whole_keys: `
    SELECT ${keyColumns} FROM place_keys
    WHERE key IN (SELECT prefix FROM (${broad(MAX_RANGE_ROWS)}) WHERE same BETWEEN 1 AND ${MAX_RANGE_ROWS})`,
  // 店は公的な一覧の場所よりはるかに多いので、小さいタイルに分ける。公的な一覧の場所は負の番号にする
  nearby_places: `
    SELECT * EXCLUDE (cell),
      CASE WHEN source IN ('overture', 'poi') THEN ${cell(POI_ZOOM)} ELSE -1 - ${cell(LISTED_ZOOM)} END AS cell
    FROM nearby_places`,
};

export const indexes = {
  place_keys: {
    byPrefix: prefix("key", {
      // キーと入力は src/fold.ts と places/fold.py が正規化する
      normalize: [],
      order: ["importance desc", "place_id"],
      // 1 ファイルを 1,200 行ほどにする。既定の 190 行ほどでは、前方一致が多い入力で 60 個を超えるファイルを読む
      layout: { buckets: 16_384 },
    }),
  },
  broad_prefixes: { all: all({ order: ["prefix"] }) },
  whole_keys: { byKey: exact("key", { order: ["importance desc", "place_id"] }) },
  prefix_places: { byPrefix: exact("prefix", { order: ["score desc", "place_id"] }) },
  // キーは空白を含まないので、接頭辞と種類を空白でつなげば組ごとに 1 つの値になる
  prefix_type_places: { byPrefixType: exact("prefix_type", { order: ["score desc", "place_id"] }) },
  nearby_places: { byCell: exact("cell", { order: ["place_id"] }) },
  places: { byId: exact("place_id") },
  place_id_successors: { byPreviousId: exact("previous_place_id") },
  place_identifiers: {
    byIdentifier: exact("identifier", { order: ["place_id"] }),
    byPlaceId: exact("place_id", { order: ["identifier"] }),
  },
} satisfies Config["indexes"];
