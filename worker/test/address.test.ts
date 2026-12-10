import { describe, expect, it } from "vitest";

import { addresses, alongside, withAddresses } from "../src/address";
import { makeApp } from "../src/index";
import { fixture } from "./fixture";

/** ジオコーダーの代わり。/v1/autocomplete の形で候補を返す */
const geocoder = (results: object[], status = 200) =>
  ({
    fetch: async (url: string) => {
      geocoder.calls.push(url);
      return Response.json({ results }, { status });
    },
  }) as unknown as Fetcher;
geocoder.calls = [] as string[];

/** 場所の ID (jp-city-131016・jp-town-131016-0001 の UUID v5) */
const CHIYODA = "a8fbf27f-6115-50b2-a99a-56a95cde5b2d";
const KIOI_TOWN = "b37100e3-e826-5969-9858-22e06790f83a";

const KIOI = [
  {
    address: "東京都千代田区",
    level: "city",
    prefecture_code: "13",
    local_government_code: "131016",
    street_address_id: null,
    latitude: 35.69,
    longitude: 139.75,
  },
  {
    address: "東京都千代田区紀尾井町",
    level: "street_address",
    prefecture_code: "13",
    local_government_code: "131016",
    street_address_id: "0001000",
    latitude: 35.68,
    longitude: 139.73,
  },
  {
    address: "東京都千代田区紀尾井町1番",
    level: "block_number",
    prefecture_code: "13",
    local_government_code: "131016",
    street_address_id: "0001000",
    latitude: 35.68,
    longitude: 139.73,
  },
  {
    address: "東京都千代田区紀尾井町2番",
    level: "block_number",
    prefecture_code: "13",
    local_government_code: "131016",
    street_address_id: "0001000",
    latitude: null,
    longitude: null,
  },
];

describe("addresses", () => {
  it("ジオコーダーの候補を場所の ID と種類つきの形にする。座標の無いものは除く", async () => {
    const found = await addresses(geocoder(KIOI), "千代田区紀尾井町", 10);
    expect(found.map((a) => [a.place_id, a.primary_type])).toEqual([
      [CHIYODA, "municipality"],
      [KIOI_TOWN, "machiaza"],
      [null, "address"],
    ]);
  });

  it("住所の種類を含まない絞り込みでは問い合わせない", async () => {
    const g = geocoder(KIOI);
    geocoder.calls = [];
    expect(await addresses(g, "千代田", 10, ["train_station"])).toEqual([]);
    expect(geocoder.calls).toEqual([]);
  });

  it("2 文字までの入力では問い合わせない (都道府県・市区町村・町字は場所の索引にある)", async () => {
    const g = geocoder(KIOI);
    geocoder.calls = [];
    expect(await addresses(g, " 千代 ", 10)).toEqual([]);
    expect(geocoder.calls).toEqual([]);
  });

  it("住所の候補は場所の候補が出てから待つ時間だけ待ち、遅れたら空にする", async () => {
    const never = new Promise<never>(() => {});
    expect(await alongside(Promise.resolve("p"), never, 5)).toEqual(["p", []]);
    expect(await alongside(Promise.resolve("p"), Promise.resolve([]), 5)).toEqual(["p", []]);
  });

  it("ジオコーダーが誤りを返しても空にする", async () => {
    expect(await addresses(geocoder([], 500), "千代田", 10)).toEqual([]);
  });

  it("場所の候補と同じ ID の住所は足さない", async () => {
    const found = await addresses(geocoder(KIOI), "千代田区紀尾井町", 10);
    const city = {
      place_id: CHIYODA,
      source: "city",
      kind: "city" as const,
      name: "千代田区",
      address: "東京都",
      lng: 139.75,
      lat: 35.69,
      primary_type: "municipality",
      importance: 4.8,
    };
    expect(withAddresses([city], found, 10).map((p) => p.name)).toEqual([
      "千代田区",
      "東京都千代田区紀尾井町",
      "東京都千代田区紀尾井町1番",
    ]);
  });
});

describe("GET /v1/autocomplete の住所の候補", () => {
  it("場所の候補の後ろに kind が address の候補を足し、出典にアドレス・ベース・レジストリを入れる", async () => {
    const tables = await fixture();
    const app = makeApp(async () => ({ version: "test", tables }));
    const env = { DATASET: "", GEOCODER: geocoder(KIOI.slice(2, 3)) };
    const res = await app.request("/v1/autocomplete?q=スターバックス", {}, env);
    const body = (await res.json()) as {
      places: { place_id: string | null; kind: string }[];
      source: { attribution: string[] };
    };
    expect(body.places.at(-1)).toMatchObject({ place_id: null, kind: "address" });
    expect(body.source.attribution.some((a) => a.includes("アドレス・ベース・レジストリ"))).toBe(
      true,
    );
  });
});
