// 手元の索引 (dbt で作った DuckLake の Parquet) で候補を引き、当たり方と読む量を見る。
//   pnpm tsx bench/local.ts <place_keys.parquet,...> <prefix_places.parquet,...> "しんじゅく" "吉" ...
// 表が複数のファイルに分かれているときは、カンマでつないで全部渡す
import { statSync } from "node:fs";
import { basename, dirname } from "node:path";

import { openParquet } from "@queria-io/fdl-js";
import { fileStore } from "@queria-io/fdl-js/node";

import { AUTOCOMPLETE, autocomplete, searchMode } from "../src/search";

const [keyPath, topPath, ...args] = process.argv.slice(2);
// 「@緯度,経度」を渡すと、その中心で引く。「--search」で /v1/search の引き方にする
const center = args
  .find((a) => a.startsWith("@"))
  ?.slice(1)
  .split(",")
  .map(Number);
const near = center ? { lat: center[0], lng: center[1] } : undefined;
const mode = args.includes("--search") ? searchMode(near !== undefined) : AUTOCOMPLETE;
const inputs = args.filter((a) => !a.startsWith("@") && a !== "--search");
let reads = 0;
let bytes = 0;
const open = (path: string) =>
  openParquet(
    fileStore(dirname(path)),
    { key: basename(path), bytes: statSync(path).size, rows: 0 },
    {
      onRead: (n) => {
        reads += 1;
        bytes += n;
      },
    },
  );
const openAll = (paths: string) => Promise.all(paths.split(",").map(open));
const index = { key: await openAll(keyPath), top: await openAll(topPath) };
for (const input of inputs) {
  [reads, bytes] = [0, 0];
  const t0 = performance.now();
  const places = await autocomplete(index, { input, near, limit: 5 }, mode);
  const ms = (performance.now() - t0).toFixed(0);
  console.log(
    `${input}\t${ms}ms\t${reads} reads ${(bytes / 1024).toFixed(0)}KB\t${places.map((p) => `${p.name}(${p.address ?? ""})`).join(" / ")}`,
  );
}
