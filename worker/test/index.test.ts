import { describe, expect, it } from "vitest";

import { makeApp } from "../src/index";
import { fixture } from "./fixture";

const tables = await fixture();
const app = makeApp(async () => ({ version: "places_search-20261130-test", tables }));
const env = { DATASET: "" };
const get = (path: string) => app.request(path, {}, env);
const post = (path: string, body: unknown) =>
  app.request(
    path,
    { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } },
    env,
  );

describe("GET /v1/autocomplete", () => {
  it("候補と出典を返す", async () => {
    const res = await get("/v1/autocomplete?q=しんじゅく&limit=2");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      places: { place_id: string; lat: number; lng: number }[];
      source: { dataset: string; attribution: string[] };
    };
    expect(body.places[0]).toEqual({
      place_id: "station-003766",
      name: "新宿駅",
      address: "東京都新宿区",
      kind: "station",
      type: "train_station",
      lat: 35.69,
      lng: 139.7,
    });
    expect(body.source.dataset).toBe("queria/places_search");
    expect(body.source.attribution.some((a) => a.includes("鉄道データ"))).toBe(true);
  });

  it("type を繰り返して絞る", async () => {
    const res = await get("/v1/autocomplete?q=新宿&type=sublocality&type=locality");
    const body = (await res.json()) as { places: { type: string }[] };
    expect(body.places.map((s) => s.type)).toEqual(["locality", "sublocality"]);
  });

  it("leaves former municipalities out of search and nearby, but reads one by its ID", async () => {
    const found = (await (await get("/v1/autocomplete?q=筑波町")).json()) as {
      places: { place_id: string }[];
    };
    expect(found.places.map((p) => p.place_id)).not.toContain("former-08B0001");
    const near = (await (await get("/v1/nearby?lat=36.22&lng=140.10&radius=1000")).json()) as {
      places: { place_id: string }[];
    };
    expect(near.places.map((p) => p.place_id)).not.toContain("former-08B0001");
    expect((await get("/v1/places/former-08B0001")).status).toBe(200);
  });

  it("誤りは共通の形で返す", async () => {
    const res = await get("/v1/autocomplete?q=&limit=0");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
    expect((await get("/v1/autocomplete?q=a&lat=35")).status).toBe(400);
  });
});

describe("/v1/places", () => {
  it("ID から詳細を返す", async () => {
    const res = await get("/v1/places/station-003766");
    const body = (await res.json()) as { place: { lines: string[]; source_url: string } };
    expect(body.place.lines).toEqual(["JR山手線", "小田急小田原線"]);
  });

  it("無い ID は 404", async () => {
    const res = await get("/v1/places/station-000000");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  it("batch は渡した順・同じ数で返す", async () => {
    const res = await post("/v1/places/batch", { place_ids: ["pref-13", "nope-1", "pref-13"] });
    const body = (await res.json()) as {
      results: ({ place: { name: string } } | { error: { code: string } })[];
    };
    expect(body.results.map((r) => ("place" in r ? r.place.name : r.error.code))).toEqual([
      "東京都",
      "not_found",
      "東京都",
    ]);
  });
});

it("仕様書を出す", async () => {
  const res = await get("/openapi.json");
  const spec = (await res.json()) as { paths: Record<string, unknown> };
  expect(Object.keys(spec.paths).sort()).toEqual([
    "/v1/autocomplete",
    "/v1/nearby",
    "/v1/places/batch",
    "/v1/places/{place_id}",
    "/v1/search",
  ]);
});

describe("GET /v1/nearby", () => {
  const near = async (query: string) =>
    (await (await get(`/v1/nearby?${query}`)).json()) as {
      places: { name: string; distance_m: number }[];
    };

  it("近い順に距離つきで返す", async () => {
    const body = await near("lat=35.69&lng=139.70&radius=1000");
    expect(body.places.map((p) => p.distance_m)).toEqual(
      body.places.map((p) => p.distance_m).toSorted((a, b) => a - b),
    );
    expect(body.places.map((p) => p.name)).toContain("新宿駅");
    expect(body.places.map((p) => p.name)).toContain("スターバックス 新宿南口店");
  });

  it("種類で絞る", async () => {
    const body = await near("lat=35.69&lng=139.70&radius=5000&type=train_station");
    expect(body.places).toHaveLength(2);
    expect(body.places.every((p) => p.name.endsWith("駅"))).toBe(true);
  });

  it("POI を含む半径の上限を超えると 400", async () => {
    expect((await get("/v1/nearby?lat=35.69&lng=139.70&radius=5000")).status).toBe(400);
    expect(
      (await get("/v1/nearby?lat=35.69&lng=139.70&radius=5001&type=train_station")).status,
    ).toBe(400);
  });
});

describe("GET /v1/search", () => {
  it("名前の途中の語の頭からも引く", async () => {
    const res = await get("/v1/search?q=新宿南口");
    const body = (await res.json()) as { places: { name: string }[] };
    expect(body.places.map((p) => p.name)).toEqual(["スターバックス 新宿南口店"]);
  });

  it("別のメソッドは 405", async () => {
    const res = await app.request("/v1/search?q=a", { method: "POST" }, env);
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("GET");
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "method_not_allowed",
    );
  });

  it("q は必須", async () => {
    expect((await get("/v1/search")).status).toBe(400);
  });
});
