import { describe, expect, it } from "vitest";

import { autocomplete, keyBucket, score, terms } from "../src/search";
import { fixture } from "./fixture";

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
    const top = { maxRangeRows: 0, distanceWeight: 0.5 };
    const kyoto = { longitude: 135.76, latitude: 34.99 };
    const near = await autocomplete(index, { input: "すたば", limit: 5, near: kyoto }, top);
    expect(near[0]?.name).toBe("スターバックス 京都駅店");
  });
});

describe("terms", () => {
  it("空白で語に分けて正規化する", () => {
    expect(terms(" しんじゅく　ミナミ ")).toEqual(["シンシユク", "ミナミ"]);
  });
});

describe("place_keys のファイル", () => {
  it("入力の 1 文字目のファイルだけを開く", async () => {
    const opened: number[] = [];
    const recording = {
      ...index,
      key: (bucket: number) => {
        opened.push(bucket);
        return index.key(bucket);
      },
    };
    await autocomplete(recording, { input: "しんじゅ", limit: 5 });
    expect(opened).toEqual([keyBucket("シ")]);
  });
});
