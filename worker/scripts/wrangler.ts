// wrangler を流す前に、データセットの名前 (DATASET) から FDL のリポジトリの id を data.queria.io の fdl.json で引き、
// DATA_SOURCE として渡す。データセットを作り直して id が変わっても、流し直せば新しい id を読む
// 使い方: tsx scripts/wrangler.ts deploy
import { spawnSync } from "node:child_process";

import { DATASET } from "../src/answer";

const res = await fetch(`https://data.queria.io/datasets/${DATASET}/fdl.json`);
if (!res.ok) throw new Error(`${DATASET} の fdl.json を取得できません (${res.status})`);
const { id }: { id: string } = await res.json();

const args = [...process.argv.slice(2), "--var", `DATA_SOURCE:${id}/`];
const { status } = spawnSync("wrangler", args, { stdio: "inherit" });
process.exit(status ?? 1);
