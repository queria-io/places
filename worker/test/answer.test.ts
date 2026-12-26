import { expect, it } from "vitest";

import { attributionOf } from "../src/answer";

it("Wikidata だけにある場所にも、場所と所在地の出典を返す", () => {
  expect(attributionOf(["wikidata"])).toEqual([
    "Wikidata",
    "「アドレス・ベース・レジストリ」（デジタル庁）を加工して作成",
  ]);
});
