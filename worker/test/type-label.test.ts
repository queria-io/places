import { describe, expect, it } from "vitest";

import { typeLabel } from "../src/type-label";

describe("typeLabel", () => {
  it("種類を日本語の表示名にする", () => {
    expect(typeLabel("train_station")).toBe("駅");
    expect(typeLabel("atm")).toBe("ATM");
    expect(typeLabel("street_address")).toBe("住所");
  });

  it("表に無い種類は type をそのまま返す", () => {
    expect(typeLabel("new_overture_category")).toBe("new_overture_category");
  });
});
