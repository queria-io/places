import { describe, expect, it } from "vitest";

import cases from "../../cases/place_id.json";
import { currentPlaceId, placeUuid } from "../src/place-id";

describe("placeUuid", () => {
  it.each(cases)("$name → $place_id (macros/place_uuid.sql と同じ)", async (c) => {
    expect(await placeUuid(c.name)).toBe(c.place_id);
  });
});

describe("currentPlaceId", () => {
  it("UUID にする前の ID を今の ID にする", async () => {
    expect(await currentPlaceId("station-003766")).toBe("9e393e15-cdb7-576e-8f7a-667184a7e349");
    expect(await currentPlaceId("town-131041-0024")).toBe("b1277933-693c-5df5-a6b0-1f86989a148e");
    expect(await currentPlaceId("poi-00000000-0000-4000-8000-000000000001")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
  });

  it("UUID は小文字にする", async () => {
    expect(await currentPlaceId("9E393E15-CDB7-576E-8F7A-667184A7E349")).toBe(
      "9e393e15-cdb7-576e-8f7a-667184a7e349",
    );
  });
});
