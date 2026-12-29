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
  host: r2({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
    bucket: process.env.R2_INDEX_BUCKET ?? "places-index-stg",
  }),
  // 接頭辞と種類ごとの上位を求める集計は、既定の 2 GiB では足りずに止まることがある
  limits: { buildMemoryBytes: 8 * 1024 ** 3 },
  output: "./src/sdb.generated.ts",
} satisfies Config;
