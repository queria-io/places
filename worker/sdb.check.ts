// 新しい索引に切り替える前に、答えを確かめる検査。1 つでも違えば sdb deploy が止まり、使用中の索引が残る。
// Worker と同じ関数で引く。月々の更新で動かない答えだけを書く
import assert from "node:assert/strict";

import { nearby } from "./src/nearby.ts";
import { autocomplete, type Query } from "./src/search.ts";
import type { Database } from "./src/sdb.generated.ts";
import { broadOf } from "./src/source.ts";

const SHINJUKU = { latitude: 35.6896, longitude: 139.7006 };
const TOKYO = { latitude: 35.6812, longitude: 139.7671 };

/** 入力と、先頭に出る場所の名前。どの表で答える入力も 1 つは入れる */
const FIRST: [query: Omit<Query, "limit">, name: RegExp][] = [
  // 前もって並べた上位 (prefix_places)。漢字と、ひらがなの読み
  [{ input: "新宿" }, /^新宿駅$/],
  [{ input: "しんじゅく" }, /^新宿駅$/],
  [{ input: "新宿", types: ["train_station"] }, /^新宿駅$/],
  // 前方一致 (place_keys)
  [{ input: "東京都庁" }, /^東京都庁/],
  // 2 語目を所在地で絞る
  [{ input: "日野 滋賀" }, /^日野町$/],
  // チェーンの略称。中心の近くの店 (whole_keys)
  [{ input: "スタバ", near: SHINJUKU }, /^スターバックス.*新宿/],
];

export const expect = async (db: Database): Promise<void> => {
  const index = { version: "", db, broad: await broadOf(db) };
  for (const [query, name] of FIRST) {
    const [first] = await autocomplete(index, { ...query, limit: 1 });
    assert.match(first?.name ?? "", name, JSON.stringify(query));
  }

  const near = await nearby(index, {
    center: TOKYO,
    radius: 500,
    types: ["train_station"],
    limit: 20,
  });
  const station = near.find((p) => p.name === "東京駅");
  assert.ok(station, "東京駅の周りに東京駅が無い");
  // 店も引けること
  assert.ok((await nearby(index, { center: TOKYO, radius: 200, limit: 20 })).length === 20);

  const [place] = await db.places.byId(station.place_id);
  assert.equal(place?.name, "東京駅");
};
