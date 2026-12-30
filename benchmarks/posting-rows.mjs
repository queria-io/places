import { readFile } from "node:fs/promises";
import { join } from "node:path";

const sources = [
  ["stations", "railway/N02-24_Station", "N02_005", ["中央", "公園", "大学", "東京", "温泉", "新宿", "駅前", "空港", "東京大学", "該当なし"]],
  ["schools", "school/P29-21", "P29_004", ["学校", "小学", "中学", "高校", "幼稚", "大学", "市立", "中央", "高等学校", "該当なし"]],
  ["medical", "medical/P04-20", "P04_002", ["歯科", "医院", "病院", "内科", "医療", "法人", "東京", "中央", "クリニック", "該当なし"]],
];

export default async function workloads() {
  const root = process.env.NLFTP_DATA;
  if (!root) throw Error("Set NLFTP_DATA to the directory containing railway, school and medical");
  const cases = [];
  for (const [name, path, field, terms] of sources) {
    const { features } = JSON.parse(await readFile(join(root, path + ".geojson"), "utf8"));
    const values = features.map(f => f.properties[field]).filter(v => typeof v === "string" && v.trim());
    if (values.length < 10000) throw Error(name + " has fewer than 10,000 usable names");
    const count = 10000;
    const titles = Array.from({ length: count }, (_, i) => values[Math.floor(i * values.length / count)]);
    cases.push({ name, terms, titles });
  }
  return cases;
}
