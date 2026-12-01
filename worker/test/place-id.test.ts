import { describe, expect, it } from "vitest";

import cases from "../../cases/place_id.json";
import { placeUuid } from "../src/place-id";

describe("placeUuid", () => {
  it.each(cases)("$name → $place_id (macros/place_uuid.sql と同じ)", async (c) => {
    expect(await placeUuid(c.name)).toBe(c.place_id);
  });
});
