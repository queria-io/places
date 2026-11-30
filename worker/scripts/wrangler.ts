// wrangler を流す前に、データセットの名前 (DATASET) から R2 の置き場 (storage_key) を Queria の API で引き、
// DATA_SOURCE として渡す。データセットを作り直して storage_key が変わっても、流し直せば新しい置き場を読む
// 使い方: tsx scripts/wrangler.ts deploy
import { spawnSync } from "node:child_process";

import { DATASET } from "../src/answer";

const res = await fetch(`https://queria.io/api/datasets/${DATASET}`);
if (!res.ok) throw new Error(`${DATASET} を取得できません (${res.status})`);
const { dataset }: { dataset: { storage_key: string } } = await res.json();

const args = [...process.argv.slice(2), "--var", `DATA_SOURCE:${dataset.storage_key}/`];
const { status } = spawnSync("wrangler", args, { stdio: "inherit" });
process.exit(status ?? 1);
