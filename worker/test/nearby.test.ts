import { describe, expect, it } from "vitest";

import { bboxCircle, cellsAround, nearby, withPoi } from "../src/nearby";
import { fixture } from "./fixture";

describe("cellsAround", () => {
  it("公的な一覧の種類だけなら POI の cell を読まない", () => {
    const q = { center: { latitude: 35.68, longitude: 139.77 }, radius: 500, limit: 5 };
    const listed = cellsAround({ ...q, types: ["train_station"] });
    expect(listed.every((c) => c < 0)).toBe(true);
    expect(cellsAround(q).filter((c) => c < 0)).toEqual(listed);
    expect(cellsAround(q).some((c) => c >= 0)).toBe(true);
  });

  it("場所の無い、極に近い緯度では何も読まない", () => {
    for (const latitude of [90, 89.95, 85.1, -90]) {
      expect(cellsAround({ center: { latitude, longitude: 0 }, radius: 1000, limit: 5 })).toEqual(
        [],
      );
    }
    expect(
      cellsAround({ center: { latitude: 85, longitude: 0 }, radius: 1000, limit: 5 }).length,
    ).toBeGreaterThan(0);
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

describe("nearby", () => {
  it("索引の cell (sdb.tables.ts) と同じ番号で引き、公的な一覧の場所と店を近い順に返す", async () => {
    const center = { longitude: 139.7, latitude: 35.69 };
    const found = await nearby(await fixture(), { center, radius: 1000, limit: 20 });
    const names = found.map((p) => p.name);
    expect(names).toContain("新宿駅");
    expect(names).toContain("スターバックス 新宿南口店");
    expect(found.map((p) => p.distance)).toEqual(
      found.map((p) => p.distance).toSorted((a, b) => a - b),
    );
  });
});
