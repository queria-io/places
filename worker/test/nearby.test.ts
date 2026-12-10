import { describe, expect, it } from "vitest";

import { bboxCircle, cellsAround, morton, withPoi } from "../src/nearby";

describe("morton", () => {
  it("x を偶数ビット、y を奇数ビットに並べる (nearby_places.sql と同じ)", () => {
    expect(morton(1, 0)).toBe(1);
    expect(morton(0, 1)).toBe(2);
    expect(morton(3, 3)).toBe(15);
    expect(morton(14552, 6451)).toBe(
      Array.from(
        { length: 14 },
        (_, i) => (((14552 >> i) & 1) << (2 * i)) + (((6451 >> i) & 1) << (2 * i + 1)),
      ).reduce((a, b) => a + b),
    );
  });
});

describe("cellsAround", () => {
  it("公的な一覧の種類だけなら POI の cell を読まない", () => {
    const q = { center: { latitude: 35.68, longitude: 139.77 }, radius: 500, limit: 5 };
    const listed = cellsAround({ ...q, types: ["train_station"] });
    expect(cellsAround(q)).toHaveLength(listed.length * 2);
    expect(listed.every((c) => c < 2 ** 28)).toBe(true);
  });

  it("飲食店などを含めば POI も読む", () => {
    expect(withPoi(["cafe"])).toBe(true);
    expect(withPoi(["evacuation_site", "hospital"])).toBe(false);
  });
});

describe("bboxCircle", () => {
  it("範囲の中央を中心に、角までを半径にする", () => {
    const { center, radius } = bboxCircle([139.69, 35.68, 139.71, 35.7]);
    expect(center).toEqual({ longitude: 139.7, latitude: 35.69 });
    expect(radius).toBeGreaterThan(1400);
    expect(radius).toBeLessThan(1500);
  });
});
