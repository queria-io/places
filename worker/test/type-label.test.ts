import { describe, expect, it } from "vitest";

import { typeLabel } from "../src/type-label";

describe("typeLabel", () => {
  it("種類を日本語の表示名にする", () => {
    expect(typeLabel("train_station")).toBe("駅");
    expect(typeLabel("atm", "ja")).toBe("ATM");
    expect(typeLabel("street_address")).toBe("住所");
  });

  it("英語は type の語を並べ、語から読めない種類だけ表から引く", () => {
    expect(typeLabel("train_station", "en")).toBe("Train station");
    expect(typeLabel("atm", "en")).toBe("ATM");
    expect(typeLabel("locality", "en")).toBe("Municipality");
  });

  it("日本語の表に無い種類は英語の表示名を返す", () => {
    expect(typeLabel("new_overture_category")).toBe("New overture category");
  });
});
