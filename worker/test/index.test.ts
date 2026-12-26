import { describe, expect, it, vi } from "vitest";

import { makeApp } from "../src/index";
import { fixture } from "./fixture";

const index = await fixture();
const app = makeApp(async () => index);
const env = { DATASET: "" };
const get = (path: string) => app.request(path, {}, env);
const post = (path: string, body: unknown) =>
  app.request(
    path,
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
    env,
  );

/** 筑波町 (jp-former-08B0001 の UUID v5) */
const FORMER = "5c4129c8-0aa4-553b-a43e-143cd8dc8cd3";

describe("GET /v1/autocomplete", () => {
  it("候補と出典を返す", async () => {
    const res = await get("/v1/autocomplete?q=しんじゅく&limit=2");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      results: { place_id: string; latitude: number; longitude: number }[];
      source: { dataset: string; attribution: string };
    };
    expect(body.results[0]).toEqual({
      place_id: "9e393e15-cdb7-576e-8f7a-667184a7e349",
      name: "新宿駅",
      address: "東京都新宿区",
      kind: "station",
      type: "train_station",
      type_label: "駅",
      latitude: 35.69,
      longitude: 139.7,
    });
    expect(body.source.dataset).toBe("queria/places");
    expect(body.source.attribution).toContain("鉄道データ");
  });

  it("種類の一覧を返し、応答の種類はすべて一覧にある", async () => {
    const { types } = (await (await get("/v1/types")).json()) as {
      types: { type: string; label: string; listed: boolean }[];
    };
    const known = new Set(types.map((t) => t.type));
    expect(types.find((t) => t.type === "train_station")).toMatchObject({
      label: "駅",
      listed: true,
    });
    const near = (await (
      await get("/v1/nearby?latitude=35.69&longitude=139.70&radius=1000")
    ).json()) as {
      results: { type: string }[];
    };
    expect(near.results.length).toBeGreaterThan(0);
    expect(near.results.every((p) => known.has(p.type))).toBe(true);
  });

  it("チェーンの略称でも店を引く", async () => {
    const res = await get("/v1/autocomplete?q=すたば");
    const body = (await res.json()) as { results: { name: string }[] };
    expect(body.results.map((p) => p.name)).toEqual([
      "スターバックス 新宿南口店",
      "スターバックス 京都駅店",
    ]);
  });

  it("type を繰り返して絞る", async () => {
    const res = await get("/v1/autocomplete?q=新宿&type=machiaza&type=municipality");
    const body = (await res.json()) as { results: { type: string }[] };
    expect(body.results.map((s) => s.type)).toEqual(["municipality", "machiaza"]);
  });

  it("leaves former municipalities out of search and nearby, but reads one by its ID", async () => {
    const found = (await (await get("/v1/autocomplete?q=筑波町")).json()) as {
      results: { place_id: string }[];
    };
    expect(found.results.map((p) => p.place_id)).not.toContain(FORMER);
    const near = (await (
      await get("/v1/nearby?latitude=36.22&longitude=140.10&radius=1000")
    ).json()) as {
      results: { place_id: string }[];
    };
    expect(near.results.map((p) => p.place_id)).not.toContain(FORMER);
    expect((await get(`/v1/places/${FORMER}`)).status).toBe(200);
  });

  it("未定義のクエリパラメータは 400", async () => {
    const res = await get("/v1/autocomplete?q=しんじゅく&limt=5");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: limt" },
    });
  });

  it("誤りは共通の形で返す", async () => {
    const res = await get("/v1/autocomplete?q=&limit=0");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
    expect((await get("/v1/autocomplete?q=a&latitude=35")).status).toBe(400);
  });
});

describe("ほかの言語の名前", () => {
  type Body = { results: { place_id: string; name: string }[] };
  const names = async (path: string, headers: Record<string, string> = {}) =>
    ((await (await app.request(path, { headers }, env)).json()) as Body).results.map((p) => p.name);

  it("英語・韓国語の名前でも引ける", async () => {
    expect(await names("/v1/autocomplete?q=shinjuku%20st")).toContain("新宿駅");
    expect(await names("/v1/autocomplete?q=신주쿠")).toContain("新宿駅");
  });

  it("language で名前の言語を選び、その言語の名前が無い場所は日本語の名前を返す", async () => {
    const found = await names("/v1/autocomplete?q=しんじゅく&language=en&limit=5");
    expect(found).toContain("Shinjuku Station");
    expect(found).toContain("新宿三丁目駅");
  });

  it("language の既定は ja で、Accept-Language は参照しない", async () => {
    const path = "/v1/autocomplete?q=しんじゅく&limit=1";
    const headers = { "Accept-Language": "en-US,en;q=0.9" };
    expect(await names(path)).toEqual(["新宿駅"]);
    expect(await names(path, headers)).toEqual(["新宿駅"]);
    expect(await names(`${path}&language=ko`, headers)).toEqual(["신주쿠역"]);
    expect(await names(`${path}&language=zh-Hant`, headers)).toEqual(["新宿站"]);
  });

  it("英語では所在地もローマ字にし、中国語・韓国語では日本語のまま", async () => {
    type Places = { results: { name: string; address: string | null }[] };
    const first = async (path: string) =>
      ((await (await app.request(path, {}, env)).json()) as Places).results[0];
    expect(await first("/v1/autocomplete?q=しんじゅく&language=en&limit=1")).toMatchObject({
      name: "Shinjuku Station",
      address: "Shinjuku-ku, Tokyo",
    });
    expect((await first("/v1/autocomplete?q=しんじゅく&language=ko&limit=1")).address).toBe(
      "東京都新宿区",
    );
    expect(await names("/v1/autocomplete?q=shinjuku%20tokyo")).toContain("新宿駅");
  });

  it("詳細も language の名前を返す", async () => {
    const res = await get("/v1/places/9e393e15-cdb7-576e-8f7a-667184a7e349?language=zh-Hans");
    expect(((await res.json()) as { place: { name: string } }).place.name).toBe("新宿站");
    expect(res.headers.get("Vary")).toBeNull();
  });

  it("対応していない言語は 400", async () => {
    expect((await get("/v1/autocomplete?q=しんじゅく&language=fr")).status).toBe(400);
  });
});

describe("/v1/places", () => {
  const station = "9e393e15-cdb7-576e-8f7a-667184a7e349";
  const cafe = "00000000-0000-4000-8000-000000000001";
  const detailOf = async (id: string, query = "") =>
    ((await (await get(`/v1/places/${id}${query}`)).json()) as { place: Record<string, unknown> })
      .place;

  it("既定では場所の基本項目だけを返す", async () => {
    expect(await detailOf(station)).toEqual({
      place_id: station,
      name: "新宿駅",
      address: "東京都新宿区",
      latitude: 35.69,
      longitude: 139.7,
      kind: "station",
      type: "train_station",
      type_label: "駅",
      country: "JP",
      source_type: "station",
      source_id: "003766",
      reading: null,
      local_government_code: null,
    });
  });

  it.each([
    ["contact", { phone: null, websites: null, opening_hours: null }],
    [
      "industry",
      { brand: null, industry_code: null, industry_detail_code: null, industry_detail_name: null },
    ],
    ["lines", { lines: ["JR山手線", "小田急小田原線"] }],
    ["photos", { photos: null }],
    ["wikidata", { wikidata_id: null }],
  ] as const)("include=%s は指定した組だけを追加する", async (group, extra) => {
    const expected = { ...(await detailOf(station)), ...extra };
    const query = `?include=${group}`;
    expect(await detailOf(station, query)).toEqual(expected);
    const res = await post(`/v1/places/batch${query}`, { place_ids: [station] });
    expect(await res.json()).toEqual({
      results: [{ place: expected, source: expect.any(Object) }],
      source: expect.any(Object),
    });
  });

  it("未知の組を含む include は単件でも batch でも 400", async () => {
    const query = "?include=contact,unknown";
    for (const res of [
      await get(`/v1/places/${station}${query}`),
      await post(`/v1/places/batch${query}`, { place_ids: [station] }),
    ]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
  });

  it("複数の組を同時に指定でき、値がない路線は null になる", async () => {
    expect(await detailOf(cafe, "?include=contact,industry,lines,photos,wikidata")).toMatchObject({
      lines: null,
      phone: "03-0000-0000",
      websites: ["https://example.com/a", "https://example.com/b"],
      brand: "スターバックス",
      industry_code: "76",
      industry_detail_code: "7671",
      industry_detail_name: "喫茶店",
      opening_hours: "Mo-Su 07:00-22:00",
      wikidata_id: "Q1",
      photos: [
        {
          url: "https://upload.wikimedia.org/a/640px-A.jpg",
          width: 640,
          height: 480,
          author: "Example",
          license: "CC BY-SA 4.0",
          license_url: "https://creativecommons.org/licenses/by-sa/4.0",
          source_url: "https://commons.wikimedia.org/wiki/File:A.jpg",
        },
      ],
    });
  });

  it("UUID にする前の ID と大文字の UUID も引ける", async () => {
    for (const id of ["station-003766", "9E393E15-CDB7-576E-8F7A-667184A7E349"]) {
      const body = (await (await get(`/v1/places/${id}`)).json()) as {
        place: { place_id: string };
      };
      expect(body.place.place_id).toBe("9e393e15-cdb7-576e-8f7a-667184a7e349");
    }
    const res = await post("/v1/places/batch", {
      place_ids: ["pref-13", "poi-00000000-0000-4000-8000-000000000001"],
    });
    const body = (await res.json()) as { results: { place: { name: string } }[] };
    expect(body.results.map((r) => r.place.name)).toEqual(["東京都", "スターバックス 新宿南口店"]);
  });

  it("出典のコードが変わる前の ID では、今の場所を今の ID で返す", async () => {
    const previous = "00000000-0000-4000-8000-0000000000a1";
    const { place } = (await (await get(`/v1/places/${previous}`)).json()) as {
      place: { place_id: string; name: string };
    };
    expect(place.name).toBe("新宿区役所");
    expect(place.place_id).not.toBe(previous);
    const res = await post("/v1/places/batch", {
      place_ids: [previous, "00000000-0000-5000-8000-000000000000", place.place_id],
    });
    const { results } = (await res.json()) as { results: { place?: { place_id: string } }[] };
    expect(results.map((r) => r.place?.place_id)).toEqual([
      place.place_id,
      undefined,
      place.place_id,
    ]);
  });

  it("ほかのデータの ID から場所を引き、その場所のほかの ID も返す", async () => {
    const res = await get(
      "/v1/places/lookup?id_type=wikidata&id_value=Q179645&include=identifiers",
    );
    expect(await res.json()).toMatchObject({
      results: [
        {
          name: "新宿区",
          identifiers: [
            { id_type: "geonameid", id_value: "1852083" },
            { id_type: "jp.local_government_code", id_value: "131041" },
            { id_type: "wikidata", id_value: "Q179645" },
          ],
        },
      ],
      source: { attribution: expect.any(String) },
    });
  });

  it("1 つの ID が付く場所を全部返し、該当なしは空の配列を返す", async () => {
    const lookup = async (query: string) =>
      (await (await get(`/v1/places/lookup?${query}`)).json()) as {
        results: { place_id: string }[];
      };
    const { results } = await lookup("id_type=fsq_place_id&id_value=000000000000000000000001");
    expect(results).toHaveLength(2);
    expect(results[0]).not.toHaveProperty("identifiers");
    // 種類が違えば、同じ値でも引かない
    expect((await lookup("id_type=geonameid&id_value=Q179645")).results).toEqual([]);
  });

  it.each(["id_type=unknown&id_value=1", "id_type=wikidata", "id_value=Q179645"])(
    "lookup の %s は 400",
    async (query) => {
      expect((await get(`/v1/places/lookup?${query}`)).status).toBe(400);
    },
  );

  it("ほかの ID が無い場所の identifiers は null", async () => {
    const res = await get(`/v1/places/${cafe}?include=identifiers`);
    expect(await res.json()).toMatchObject({ place: { identifiers: null } });
  });

  it("無い ID は 404", async () => {
    const res = await get("/v1/places/00000000-0000-5000-8000-000000000000");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  it("batch の本文が無いか、JSON として送っていなければ 400", async () => {
    const body = JSON.stringify({ place_ids: [station] });
    for (const init of [{}, { body }]) {
      const res = await app.request("/v1/places/batch", { method: "POST", ...init }, env);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
  });

  it("batch の未定義の JSON キーは 400", async () => {
    const res = await post("/v1/places/batch", { place_ids: ["nope-1"], langauge: "ja" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: langauge" },
    });
  });

  it.each(["", "?include=contact,photos&language=en", "?include=identifiers"])(
    "batch%s は重複や存在しない ID も含め、単件取得と同じ応答を入力順に返す",
    async (query) => {
      const ids = [cafe, "nope-1", "station-003766", cafe];
      const res = await post(`/v1/places/batch${query}`, { place_ids: ids });
      expect(res.status).toBe(200);
      const results = await Promise.all(
        ids.map(async (id) => (await get(`/v1/places/${id}${query}`)).json()),
      );
      expect(await res.json()).toEqual({ results, source: expect.any(Object) });
    },
  );
});

it("仕様書を出す", async () => {
  const res = await get("/openapi.json");
  const spec = (await res.json()) as {
    paths: Record<string, { get?: { parameters: { name: string }[] } }>;
  };
  const detailOperation = {
    parameters: expect.arrayContaining([
      expect.objectContaining({
        name: "include",
        in: "query",
        required: false,
        schema: expect.objectContaining({ type: "string" }),
      }),
    ]),
    responses: { "400": expect.any(Object) },
  };
  expect(spec).toMatchObject({
    paths: {
      "/v1/places/{place_id}": { get: detailOperation },
      "/v1/places/batch": { post: detailOperation },
    },
    components: {
      schemas: {
        Place: {
          allOf: expect.arrayContaining([
            expect.objectContaining({
              required: ["country", "source_type", "source_id", "reading", "local_government_code"],
              properties: expect.objectContaining({
                photos: expect.objectContaining({ type: ["array", "null"] }),
              }),
            }),
          ]),
        },
      },
    },
  });
  expect(spec).toMatchObject({
    security: [{ ApiKeyQuery: [] }, { ApiKeyBearer: [] }],
    components: {
      schemas: {
        AutocompleteResponse: { required: ["results", "source"] },
        SearchResponse: { required: ["results", "source"] },
        NearbyResponse: {
          properties: {
            results: {
              type: "array",
              items: {
                allOf: expect.arrayContaining([
                  expect.objectContaining({
                    properties: { distance: expect.objectContaining({ type: "integer" }) },
                    required: ["distance"],
                  }),
                ]),
              },
            },
          },
        },
        PlacesBatchResponse: {
          properties: {
            results: {
              items: {
                anyOf: [
                  { $ref: "#/components/schemas/PlaceResponse" },
                  { $ref: "#/components/schemas/Error" },
                ],
              },
            },
          },
        },
      },
    },
  });
  expect(Object.keys(spec.paths).sort()).toEqual([
    "/v1/autocomplete",
    "/v1/nearby",
    "/v1/places/batch",
    "/v1/places/lookup",
    "/v1/places/{place_id}",
    "/v1/search",
    "/v1/types",
  ]);
  expect(spec.paths["/v1/autocomplete"].get?.parameters).toContainEqual(
    expect.objectContaining({
      name: "language",
      required: false,
      schema: expect.objectContaining({ default: "ja" }),
    }),
  );
  expect(spec.paths["/v1/autocomplete"].get?.parameters).toContainEqual(
    expect.objectContaining({
      name: "session",
      in: "query",
      required: false,
      schema: expect.objectContaining({ pattern: "^[A-Za-z0-9_-]{8,64}$" }),
    }),
  );
  expect(spec.paths["/v1/search"].get?.parameters.map((p) => p.name)).not.toContain("session");
});

describe("GET /v1/nearby", () => {
  const near = async (query: string) =>
    (await (await get(`/v1/nearby?${query}`)).json()) as {
      results: { name: string; distance: number }[];
    };

  it("distance は検索の中心からの距離をメートル単位の整数で返す", async () => {
    const body = await near("latitude=35.691&longitude=139.70&radius=500&type=train_station");
    expect(body.results).toContainEqual(expect.objectContaining({ name: "新宿駅", distance: 111 }));
  });

  it("近い順に距離つきで返す", async () => {
    const body = await near("latitude=35.69&longitude=139.70&radius=1000");
    expect(body.results.map((p) => p.distance)).toEqual(
      body.results.map((p) => p.distance).toSorted((a, b) => a - b),
    );
    expect(body.results.map((p) => p.name)).toContain("新宿駅");
    expect(body.results.map((p) => p.name)).toContain("スターバックス 新宿南口店");
  });

  it("種類で絞る", async () => {
    const body = await near("latitude=35.69&longitude=139.70&radius=5000&type=train_station");
    expect(body.results).toHaveLength(2);
    expect(body.results.every((p) => p.name.endsWith("駅"))).toBe(true);
  });

  it("産業分類の中分類・小分類・細分類で絞る", async () => {
    const names = async (industry: string) =>
      (await near(`latitude=35.69&longitude=139.70&radius=1000&industry=${industry}`)).results.map(
        (p) => p.name,
      );
    expect(await names("7671")).toEqual(["スターバックス 新宿南口店"]);
    expect(await names("767")).toEqual(["スターバックス 新宿南口店"]);
    expect(await names("76")).toEqual(["スターバックス 新宿南口店"]);
    expect(await names("7611")).toEqual([]);
    expect((await get("/v1/nearby?latitude=35.69&longitude=139.70&industry=7")).status).toBe(400);
  });

  it("除く種類を外す", async () => {
    const types = async (query: string) =>
      (
        (await (await get(`/v1/nearby?${query}`)).json()) as { results: { type: string }[] }
      ).results.map((p) => p.type);
    const all = await types("latitude=35.69&longitude=139.70&radius=1000");
    const rest = await types(
      "latitude=35.69&longitude=139.70&radius=1000&exclude_type=train_station",
    );
    expect(all).toContain("train_station");
    expect(rest).toEqual(all.filter((t) => t !== "train_station"));
  });

  it("人のいない設備は type で名指ししたときだけ返す", async () => {
    const names = async (path: string) =>
      ((await (await get(path)).json()) as { results: { name: string }[] }).results.map(
        (p) => p.name,
      );
    const near = (query: string) =>
      names(`/v1/nearby?latitude=35.69&longitude=139.70&radius=1000${query}`);
    expect(await near("")).not.toContain("サントリー");
    expect(await near("&type=rental_kiosk")).toEqual(["サントリー"]);
    const auto = (query: string) => names(`/v1/autocomplete?q=サントリー${query}`);
    expect(await auto("")).not.toContain("サントリー");
    expect(await auto("&type=rental_kiosk")).toContain("サントリー");
  });

  it("台帳に載っていない地図データだけの飲食店は include_unlisted のときだけ返す", async () => {
    const names = async (path: string) =>
      ((await (await get(path)).json()) as { results: { name: string }[] }).results.map(
        (p) => p.name,
      );
    const near = (query: string) =>
      names(`/v1/nearby?latitude=35.69&longitude=139.70&radius=1000${query}`);
    expect(await near("")).not.toContain("台帳なし食堂");
    expect(await near("&include_unlisted=true")).toContain("台帳なし食堂");
    const auto = (query: string) => names(`/v1/autocomplete?q=台帳なし${query}`);
    expect(await auto("")).not.toContain("台帳なし食堂");
    expect(await auto("&include_unlisted=true")).toContain("台帳なし食堂");
    const search = (query: string) =>
      names(`/v1/search?q=台帳なし&latitude=35.69&longitude=139.70${query}`);
    expect(await search("")).not.toContain("台帳なし食堂");
    expect(await search("&include_unlisted=true")).toContain("台帳なし食堂");
    expect(
      (await get("/v1/nearby?latitude=35.69&longitude=139.70&include_unlisted=yes")).status,
    ).toBe(400);
  });

  it("範囲の中の場所だけを返し、広すぎる範囲と lat・lng との併用は 400", async () => {
    const body = await near("bbox=139.695,35.685,139.705,35.695");
    expect(body.results.length).toBeGreaterThan(0);
    const wide = await near("latitude=35.69&longitude=139.70&radius=1000");
    expect(body.results.length).toBeLessThanOrEqual(wide.results.length);
    expect((await get("/v1/nearby?bbox=139.6,35.6,139.8,35.8")).status).toBe(400);
    expect((await get("/v1/nearby?bbox=139.705,35.685,139.695,35.695")).status).toBe(400);
    expect((await get("/v1/nearby?bbox=139.695,35.685,139.705,35.695&latitude=35.69")).status).toBe(
      400,
    );
  });

  it("cursor で続きを引く", async () => {
    const all = (await near("latitude=35.69&longitude=139.70&radius=1000&limit=20")).results;
    const first = (await (
      await get("/v1/nearby?latitude=35.69&longitude=139.70&radius=1000&limit=1")
    ).json()) as {
      results: { name: string }[];
      next_cursor: string | null;
    };
    expect(first.results.map((p) => p.name)).toEqual([all[0]?.name]);
    expect(first.next_cursor).toEqual(expect.any(String));
    const second = await near(
      `latitude=35.69&longitude=139.70&radius=1000&limit=20&cursor=${first.next_cursor}`,
    );
    expect(second.results.map((p) => p.name)).toEqual(all.slice(1).map((p) => p.name));
    expect((await get("/v1/nearby?latitude=35.69&longitude=139.70&cursor=1")).status).toBe(400);
  });

  it("緯度の上限と下限でも 0 件を返す", async () => {
    expect((await near("latitude=90&longitude=0")).results).toEqual([]);
    expect((await near("latitude=-90&longitude=0")).results).toEqual([]);
    expect((await near("bbox=-180,89.999,180,90")).results).toEqual([]);
  });

  it("POI を含む半径の上限を超えると 400", async () => {
    expect((await get("/v1/nearby?latitude=35.69&longitude=139.70&radius=5000")).status).toBe(400);
    expect(
      (await get("/v1/nearby?latitude=35.69&longitude=139.70&radius=5001&type=train_station"))
        .status,
    ).toBe(400);
  });
});

describe("GET /v1/search", () => {
  it("名前の途中の語の頭からも引く", async () => {
    const res = await get("/v1/search?q=新宿南口");
    const body = (await res.json()) as { results: { name: string }[] };
    expect(body.results.map((p) => p.name)).toEqual(["スターバックス 新宿南口店"]);
  });

  it("記号だけの入力は、範囲や産業分類で絞っても 0 件を返す", async () => {
    for (const area of [
      "",
      "&bbox=139.695,35.685,139.705,35.695",
      "&latitude=35.69&longitude=139.70&industry=76",
    ]) {
      const res = await get(`/v1/search?q=ー${area}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ results: [] });
    }
  });

  it("bbox を渡すとその範囲の中から引く", async () => {
    const names = async (bbox: string) =>
      (
        (await (await get(`/v1/search?q=スターバックス&bbox=${bbox}`)).json()) as {
          results: { name: string }[];
        }
      ).results.map((p) => p.name);
    expect(await names("139.695,35.685,139.705,35.695")).toEqual(["スターバックス 新宿南口店"]);
    expect(await names("140.095,36.215,140.105,36.225")).toEqual([]);
    expect(
      (
        await get(
          "/v1/search?q=a&bbox=139.695,35.685,139.705,35.695&latitude=35.69&longitude=139.7",
        )
      ).status,
    ).toBe(400);
  });

  it("産業分類で絞るときは周りの場所から引き、中心が無ければ 400", async () => {
    const res = await get(
      "/v1/search?q=スターバックス&latitude=35.69&longitude=139.70&industry=7671",
    );
    const body = (await res.json()) as { results: { name: string }[] };
    expect(body.results.map((p) => p.name)).toEqual(["スターバックス 新宿南口店"]);
    expect((await get("/v1/search?q=スターバックス&industry=7671")).status).toBe(400);
  });

  it.each([
    ["POST", "/v1/search?q=a", "GET"],
    ["POST", "/v1/types", "GET"],
    ["GET", "/v1/places/batch", "POST"],
  ])("別のメソッド (%s %s) は 405", async (method, path, allow) => {
    const res = await app.request(path, { method }, env);
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe(allow);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "method_not_allowed",
    );
  });

  it("q は必須", async () => {
    expect((await get("/v1/search")).status).toBe(400);
  });
});

describe("API キー", () => {
  const check = () => vi.fn(async () => ({ ok: true, tier: "free" }) as const);

  it("キーなしの呼び出しで照合先が返す 401 を伝える", async () => {
    const KEYS = {
      check: vi.fn(
        async () =>
          ({
            ok: false,
            status: 401,
            code: "invalid_key",
            message: "An API key is required",
          }) as const,
      ),
    };
    const res = await app.request("/v1/search?q=新宿", {}, { ...env, KEYS });
    expect(KEYS.check).toHaveBeenCalledWith(expect.objectContaining({ key: null }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "invalid_key" } });
  });

  it("入力補助の session を照合に渡し、既存のキャッシュヘッダーを返す", async () => {
    const KEYS = { check: check() };
    const res = await app.request("/v1/autocomplete?q=新宿&session=abc-1234", {}, { ...env, KEYS });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(res.headers.get("Vary")).toBeNull();
    expect(KEYS.check).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ api: "places", session: "abc-1234" }),
    );
  });

  it.each(["", "a".repeat(7), "a".repeat(65), "abc%211234", "abc-1234&session=abc-5678"])(
    "不正な session (%s) は照合の前に拒否する",
    async (session) => {
      const KEYS = { check: check() };
      const res = await app.request(
        `/v1/autocomplete?q=新宿&session=${session}`,
        {},
        { ...env, KEYS },
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
      expect(KEYS.check).not.toHaveBeenCalled();
    },
  );

  it("検索では session を照合に渡さず、未定義のパラメータとして拒否する", async () => {
    const KEYS = { check: check() };
    const res = await app.request("/v1/search?q=新宿&session=abc-1234", {}, { ...env, KEYS });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: session" },
    });
    expect(KEYS.check).toHaveBeenCalledExactlyOnceWith(
      expect.not.objectContaining({ session: expect.anything() }),
    );
  });

  it("照合が断ったら、索引を読まずにそのコードと状態で返す", async () => {
    let loaded = false;
    const guarded = makeApp(async () => {
      loaded = true;
      return index;
    });
    const seen: unknown[] = [];
    const KEYS = {
      check: async (input: unknown) => {
        seen.push(input);
        return { ok: false, status: 429, code: "rate_limited", message: "no" } as const;
      },
    };
    const res = await guarded.request(
      "/v1/autocomplete?q=しんじゅく&key=qa_x",
      {},
      { ...env, KEYS },
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: "rate_limited", message: "no" } });
    expect(loaded).toBe(false);
    expect(seen).toMatchObject([
      { api: "places", key: "qa_x", place: "query", origin: null, referer: null, ip: null },
    ]);
    expect(seen[0]).not.toHaveProperty("session");
  });

  it("仕様書にキーの渡し方を載せる", async () => {
    const body = (await (await get("/openapi.json")).json()) as {
      components: { securitySchemes: Record<string, unknown> };
    };
    expect(Object.keys(body.components.securitySchemes)).toEqual(["ApiKeyQuery", "ApiKeyBearer"]);
  });
});
