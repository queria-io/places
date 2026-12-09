// 手元の nearby_places で周りの場所を引き、読む量と時間を見る。
//   pnpm tsx bench/nearby.ts <nearby_places.parquet,...> <lat> <lng> <radius> [type...]
import { statSync } from "node:fs";
import { basename, dirname } from "node:path";

import { openParquet } from "@queria-io/fdl-js";
import { fileStore } from "@queria-io/fdl-js/node";

import { nearby } from "../src/nearby";

const [path, lat, lng, radius, ...types] = process.argv.slice(2);
let reads = 0;
let bytes = 0;
const files = await Promise.all(
  path.split(",").map((p) =>
    openParquet(
      fileStore(dirname(p)),
      { key: basename(p), bytes: statSync(p).size, rows: 0 },
      {
        onRead: (n) => {
          reads += 1;
          bytes += n;
        },
      },
    ),
  ),
);
[reads, bytes] = [0, 0];
const t0 = performance.now();
const places = await nearby(files, {
  center: { lat: Number(lat), lng: Number(lng) },
  radius: Number(radius),
  types: types.length > 0 ? types : undefined,
  limit: 5,
});
const ms = (performance.now() - t0).toFixed(0);
console.log(
  `${ms}ms\t${reads} reads ${(bytes / 1024).toFixed(0)}KB\t${places.map((p) => `${p.name}(${p.distance_m}m)`).join(" / ")}`,
);
