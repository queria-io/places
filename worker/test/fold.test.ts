import { describe, expect, it } from "vitest";

import cases from "../../cases/fold.json";
import { fold } from "../src/fold";

describe("fold", () => {
  it.each(cases as [string, string][])("%s → %s (places_search/fold.py と同じ)", (input, want) => {
    expect(fold(input)).toBe(want);
  });
});
