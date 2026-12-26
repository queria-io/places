import { describe, expect, it } from "vitest";

import { autocomplete, score, splits, terms } from "../src/search";
import { fixture, fixtureBucket } from "./fixture";

const index = await fixture();
const names = async (input: string, extra: object = {}) =>
  (await autocomplete(index, { input, limit: 5, ...extra })).map((p) => p.name);

describe("autocomplete", () => {
  it("読みの途中から引く", async () => {
    expect((await names("しんじゅ"))[0]).toBe("新宿駅");
  });

  it("表記の揺れ (ヶとケ・ひらがな) を同じに扱う", async () => {
    expect(await names("ツツジケ丘")).toContain("つつじヶ丘駅");
  });

  it("名前の後の語からも施設を引く", async () => {
    expect(await names("新宿南口")).toContain("スターバックス 新宿南口店");
  });

  it("2 語目で名前か所在地に絞る", async () => {
    expect(await names("日野 滋賀")).toEqual(["日野町"]);
  });

  it("種類で絞る", async () => {
    expect(await names("新宿", { types: ["machiaza"] })).toEqual(["新宿"]);
  });

  it("中心があれば近い候補を先にする", async () => {
    expect((await names("スターバックス"))[0]).toBe("スターバックス 新宿南口店");
    expect(
      (await names("スターバックス", { near: { longitude: 135.76, latitude: 34.99 } }))[0],
    ).toBe("スターバックス 京都駅店");
  });

  it("1 文字の読みから引く", async () => {
    expect((await names("し"))[0]).toBe("新宿駅");
  });

  it("前方一致の少ない語でキーを引き、ほかの語で絞る", async () => {
    expect(await names("南口 スターバックス")).toEqual(["スターバックス 新宿南口店"]);
  });

  it("別の出典が重ねて持つ場所は 1 件だけ返す (same_places)", async () => {
    expect(await names("新宿区役所")).toEqual(["新宿区役所"]);
  });

  it("空の入力は何も返さない", async () => {
    expect(await names("　")).toEqual([]);
  });
});

describe("score", () => {
  it("名前と一致すれば 1 足し、距離 10 倍ごとに 0.5 引く", () => {
    expect(score(5, true)).toBe(6);
    expect(score(5, false, 9)).toBeCloseTo(4.5);
    // 距離の重みを変えると、距離 10 倍ごとにその点を引く
    expect(score(5, false, 9, 1)).toBeCloseTo(4);
  });
});

describe("中心の近くのチェーンの店", () => {
  it("前もって並べた上位で答える入力でも、キーがちょうど同じ店を近い順に混ぜる", async () => {
    // prefix_places の上位には、中心を見ずに選んだ店 (新宿南口店) だけが入る
    const broad = {
      ...index,
      broad: new Map([["スタハ", { matches: 50_000, same: 2 }]]),
      db: {
        ...index.db,
        prefix_places: {
          byPrefix: Object.assign(
            async (prefix: string) =>
              (await index.db.place_keys.byPrefix(prefix))
                .filter((r) => r.name.includes("新宿"))
                .map((r) => ({ ...r, prefix, score: r.importance + 1 })),
            { many: index.db.prefix_places.byPrefix.many },
          ),
        },
      },
    };
    const kyoto = { longitude: 135.76, latitude: 34.99 };
    const near = await autocomplete(broad, { input: "すたば", limit: 5, near: kyoto });
    expect(near[0]?.name).toBe("スターバックス 京都駅店");
  });
});

describe("terms", () => {
  it("空白で語に分けて正規化する", () => {
    expect(terms(" しんじゅく　ミナミ ")).toEqual(["シンシユク", "ミナミ"]);
  });
});

describe("前方一致が多い語", () => {
  const reads: string[] = [];
  const read = (table: string) => reads.some((path) => path.includes(`/${table}`));

  it("place_keys を読まず、prefix_places の上位で答える", async () => {
    const opened = await fixture(fixtureBucket(reads));
    const broad = { ...opened, broad: new Map([["シ", { matches: 50_000, same: 0 }]]) };
    reads.length = 0;
    expect((await autocomplete(broad, { input: "し", limit: 5 }))[0]?.name).toBe("新宿駅");
    expect(read("prefix_places")).toBe(true);
    expect(read("place_keys")).toBe(false);
  });

  it("種類で絞ると、全体の上位ではなく、種類ごとの上位で答える", async () => {
    const opened = await fixture(fixtureBucket(reads));
    const broad = { ...opened, broad: new Map([["シ", { matches: 50_000, same: 0 }]]) };
    reads.length = 0;
    const found = await autocomplete(broad, {
      input: "し",
      types: ["restaurant", "なし"],
      limit: 5,
    });
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((p) => p.primary_type))).toEqual(new Set(["restaurant"]));
    expect(read("prefix_type_places")).toBe(true);
    expect(read("prefix_places")).toBe(false);
    expect(read("place_keys")).toBe(false);
  });

  it("返せる場所が無い語では、place_keys を読まずに 0 件を返す", async () => {
    const opened = await fixture(fixtureBucket(reads));
    const broad = { ...opened, broad: new Map([["セフン銀行", { matches: 50_000, same: 0 }]]) };
    reads.length = 0;
    expect(await autocomplete(broad, { input: "セブン銀行", limit: 5 })).toEqual([]);
    expect(read("place_keys")).toBe(false);
  });

  it("前方一致の少ない語があれば、そちらで引く", async () => {
    const broad = { ...index, broad: new Map([["シ", { matches: 50_000, same: 0 }]]) };
    const [first, second] = await splits(broad, "し 西新宿");
    expect(first?.head).toBe("西新宿");
    expect(second).toMatchObject({ head: "シ", matches: 50_000 });
    expect(second?.rows).toBeUndefined();
  });
});
