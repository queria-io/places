// テスト用の小さな索引。test/fixture/ の Parquet から、本番と同じ表と検索で作る (pnpm index:test)
import { readdirSync } from "node:fs";

import type { Config } from "static-db-builder/config";
import { local } from "static-db-builder/host/local";
import { parquet } from "static-db-builder/source/parquet";
import { views } from "static-db-builder/source/views";

import { indexes, keyColumns, prefixTypePlaces, queries } from "../../sdb.tables.ts";

const files = "../fixture";
const tables = views(
  parquet({
    place_keys: readdirSync(`${files}/place_keys`)
      .toSorted()
      .map((bucket) => `${files}/place_keys/${bucket}/data_0.parquet`),
    prefix_places: `${files}/prefix_places.parquet`,
    nearby_places: `${files}/nearby_places.parquet`,
    places: `${files}/places.parquet`,
    place_id_successors: `${files}/place_id_successors.parquet`,
    place_identifiers: `${files}/place_identifiers.parquet`,
  }),
  {
    ...queries,
    // 小さな索引には前方一致が多い入力が無いので、種類ごとの上位はどの接頭辞にも作り、チェーンの名前と
    // 都道府県のキーも入れておく
    prefix_type_places: prefixTypePlaces(0),
    whole_keys: `SELECT ${keyColumns} FROM place_keys WHERE key IN ('スタハ', 'トウキヨウト')`,
  },
);

export default {
  // 答えの source.version に出る、データセットのバージョンの ID
  source: {
    snapshot: async (context) => ({
      ...(await tables.snapshot(context)),
      version: "01a22e95-0000-7000-8000-000000000001",
    }),
  },
  indexes,
  host: local("./out", { versioned: true }),
  output: "../../src/sdb.generated.ts",
} satisfies Config;
