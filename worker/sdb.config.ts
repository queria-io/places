// Worker が読む索引。手元に写した places データセット (pnpm mirror) から作り、R2 に置く (pnpm index)
import type { Config } from "static-db-builder/config";
import { r2 } from "static-db-builder/host/r2";
import { views } from "static-db-builder/source/views";

import { mirrorSource } from "./scripts/mirror-source.ts";
import { expect } from "./sdb.check.ts";
import { indexes, queries } from "./sdb.tables.ts";

export default {
  source: views(mirrorSource("mirror"), queries),
  indexes,
  check: { expect },
  // 1 ファイルを 1,200 行ほどにする。既定の 190 行ほどでは、前方一致が多い入力で 60 個を超えるファイルを読む
  tables: { place_keys_byPrefix: { layout: { buckets: 16_384 } } },
  host: r2({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
    bucket: process.env.R2_INDEX_BUCKET ?? "places-index-stg",
    latencyMs: 30,
  }),
  output: "./src/sdb.generated.ts",
} satisfies Config;
