import { describe, expect, it, vi } from "vitest";

import { makeApp } from "../src/index";
import { fixture } from "./fixture";

const tables = await fixture();
const app = makeApp(async () => ({ version: "places-20261130-test", tables }));
const env = { DATASET: "" };
/** 既定の言語は en なので、日本語の名前を確かめるテストは Accept-Language: ja で呼ぶ */
const JA = { "Accept-Language": "ja" };
const get = (path: string) => app.request(path, { headers: JA }, env);
const post = (path: string, body: unknown) =>
  app.request(
    path,
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...JA },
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
      places: { place_id: string; latitude: number; longitude: number }[];
      source: { dataset: string; attribution: string };
    };
    expect(body.places[0]).toEqual({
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
      places: { type: string }[];
    };
    expect(near.places.length).toBeGreaterThan(0);
    expect(near.places.every((p) => known.has(p.type))).toBe(true);
  });

  it("チェーンの略称でも店を引く", async () => {
    const res = await get("/v1/autocomplete?q=すたば");
    const body = (await res.json()) as { places: { name: string }[] };
    expect(body.places.map((p) => p.name)).toEqual([
      "スターバックス 新宿南口店",
      "スターバックス 京都駅店",
    ]);
  });

  it("type を繰り返して絞る", async () => {
    const res = await get("/v1/autocomplete?q=新宿&type=machiaza&type=municipality");
    const body = (await res.json()) as { places: { type: string }[] };
    expect(body.places.map((s) => s.type)).toEqual(["municipality", "machiaza"]);
  });

  it("leaves former municipalities out of search and nearby, but reads one by its ID", async () => {
    const found = (await (await get("/v1/autocomplete?q=筑波町")).json()) as {
      places: { place_id: string }[];
    };
    expect(found.places.map((p) => p.place_id)).not.toContain(FORMER);
    const near = (await (
      await get("/v1/nearby?latitude=36.22&longitude=140.10&radius=1000")
    ).json()) as {
      places: { place_id: string }[];
    };
    expect(near.places.map((p) => p.place_id)).not.toContain(FORMER);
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

const TOKYO = "55113188-9522-5f6b-bcad-fb0823a1ee14";

describe("ほかの言語の名前", () => {
  type Body = { places: { place_id: string; name: string }[] };
  const names = async (path: string, headers: Record<string, string> = {}) =>
    ((await (await app.request(path, { headers }, env)).json()) as Body).places.map((p) => p.name);

  it("英語・韓国語の名前でも引ける", async () => {
    expect(await names("/v1/autocomplete?q=shinjuku%20st", JA)).toContain("新宿駅");
    expect(await names("/v1/autocomplete?q=신주쿠", JA)).toContain("新宿駅");
  });

  it("language で名前の言語を選び、その言語の名前が無い場所は日本語の名前を返す", async () => {
    const found = await names("/v1/autocomplete?q=しんじゅく&language=en&limit=5");
    expect(found).toContain("Shinjuku Station");
    expect(found).toContain("新宿三丁目駅");
  });

  it("language が無ければ Accept-Language に合わせ、それも無ければ英語", async () => {
    expect(
      await names("/v1/autocomplete?q=しんじゅく&limit=1", { "Accept-Language": "ko-KR,ko;q=0.9" }),
    ).toEqual(["신주쿠역"]);
    expect(
      await names("/v1/autocomplete?q=しんじゅく&limit=1", {
        "Accept-Language": "zh-TW;q=0.5, fr",
      }),
    ).toEqual(["新宿站"]);
    expect(
      await names("/v1/autocomplete?q=しんじゅく&limit=1", { "Accept-Language": "ja" }),
    ).toEqual(["新宿駅"]);
    expect(await names("/v1/autocomplete?q=しんじゅく&limit=1")).toEqual(["Shinjuku Station"]);
  });

  it("英語では所在地もローマ字にし、中国語・韓国語では日本語のまま", async () => {
    type Places = { places: { name: string; address: string | null }[] };
    const first = async (path: string) =>
      ((await (await app.request(path, {}, env)).json()) as Places).places[0];
    expect(await first("/v1/autocomplete?q=しんじゅく&language=en&limit=1")).toMatchObject({
      name: "Shinjuku Station",
      address: "Shinjuku-ku, Tokyo",
    });
    expect((await first("/v1/autocomplete?q=しんじゅく&language=ko&limit=1")).address).toBe(
      "東京都新宿区",
    );
    expect(await names("/v1/autocomplete?q=shinjuku%20tokyo", JA)).toContain("新宿駅");
  });

  it("詳細も language の名前を返す", async () => {
    const res = await get("/v1/places/9e393e15-cdb7-576e-8f7a-667184a7e349?language=zh-Hans");
    expect(((await res.json()) as { place: { name: string } }).place.name).toBe("新宿站");
    expect(res.headers.get("Vary")).toBe("Accept-Language");
  });

  it("対応していない言語は 400", async () => {
    expect((await get("/v1/autocomplete?q=しんじゅく&language=fr")).status).toBe(400);
  });
});

describe("/v1/places", () => {
  it("ID から詳細を返す", async () => {
    const res = await get("/v1/places/9e393e15-cdb7-576e-8f7a-667184a7e349");
    const body = (await res.json()) as {
      place: { country: string; source_type: string; source_id: string; lines: string[] };
    };
    expect(body.place).toMatchObject({
      country: "JP",
      source_type: "station",
      source_id: "003766",
    });
    expect(body.place.lines).toEqual(["JR山手線", "小田急小田原線"]);
  });

  it("店の電話・Web サイト・ブランド・産業分類・営業時間・写真を返し、ほかの場所は null", async () => {
    const detailOf = async (id: string) =>
      ((await (await get(`/v1/places/${id}`)).json()) as { place: Record<string, unknown> }).place;
    expect(await detailOf("00000000-0000-4000-8000-000000000001")).toMatchObject({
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
    expect(await detailOf("9e393e15-cdb7-576e-8f7a-667184a7e349")).toMatchObject({
      phone: null,
      websites: null,
      brand: null,
      industry_code: null,
      opening_hours: null,
      wikidata_id: null,
      photos: [],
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

  it("無い ID は 404", async () => {
    const res = await get("/v1/places/00000000-0000-5000-8000-000000000000");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  it("batch の未定義の JSON キーは 400", async () => {
    const res = await post("/v1/places/batch", { place_ids: [TOKYO], langauge: "ja" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: "Unknown parameter: langauge" },
    });
  });

  it("batch は渡した順・同じ数で返す", async () => {
    const res = await post("/v1/places/batch", {
      place_ids: [TOKYO, "nope-1", TOKYO],
    });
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
  const spec = (await res.json()) as {
    paths: Record<string, { get?: { parameters: { name: string }[] } }>;
  };
  expect(Object.keys(spec.paths).sort()).toEqual([
    "/v1/autocomplete",
    "/v1/nearby",
    "/v1/places/batch",
    "/v1/places/{place_id}",
    "/v1/search",
    "/v1/types",
  ]);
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
      places: { name: string; distance_m: number }[];
    };

  it("近い順に距離つきで返す", async () => {
    const body = await near("latitude=35.69&longitude=139.70&radius=1000");
    expect(body.places.map((p) => p.distance_m)).toEqual(
      body.places.map((p) => p.distance_m).toSorted((a, b) => a - b),
    );
    expect(body.places.map((p) => p.name)).toContain("新宿駅");
    expect(body.places.map((p) => p.name)).toContain("スターバックス 新宿南口店");
  });

  it("種類で絞る", async () => {
    const body = await near("latitude=35.69&longitude=139.70&radius=5000&type=train_station");
    expect(body.places).toHaveLength(2);
    expect(body.places.every((p) => p.name.endsWith("駅"))).toBe(true);
  });

  it("産業分類の中分類・小分類・細分類で絞る", async () => {
    const names = async (industry: string) =>
      (await near(`latitude=35.69&longitude=139.70&radius=1000&industry=${industry}`)).places.map(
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
        (await (await get(`/v1/nearby?${query}`)).json()) as { places: { type: string }[] }
      ).places.map((p) => p.type);
    const all = await types("latitude=35.69&longitude=139.70&radius=1000");
    const rest = await types(
      "latitude=35.69&longitude=139.70&radius=1000&exclude_type=train_station",
    );
    expect(all).toContain("train_station");
    expect(rest).toEqual(all.filter((t) => t !== "train_station"));
  });

  it("人のいない設備は type で名指ししたときだけ返す", async () => {
    const names = async (path: string) =>
      ((await (await get(path)).json()) as { places: { name: string }[] }).places.map(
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
      ((await (await get(path)).json()) as { places: { name: string }[] }).places.map(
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
    expect(body.places.length).toBeGreaterThan(0);
    const wide = await near("latitude=35.69&longitude=139.70&radius=1000");
    expect(body.places.length).toBeLessThanOrEqual(wide.places.length);
    expect((await get("/v1/nearby?bbox=139.6,35.6,139.8,35.8")).status).toBe(400);
    expect((await get("/v1/nearby?bbox=139.705,35.685,139.695,35.695")).status).toBe(400);
    expect((await get("/v1/nearby?bbox=139.695,35.685,139.705,35.695&latitude=35.69")).status).toBe(
      400,
    );
  });

  it("cursor で続きを引く", async () => {
    const all = (await near("latitude=35.69&longitude=139.70&radius=1000&limit=20")).places;
    const first = (await (
      await get("/v1/nearby?latitude=35.69&longitude=139.70&radius=1000&limit=1")
    ).json()) as {
      places: { name: string }[];
      next_cursor: string | null;
    };
    expect(first.places.map((p) => p.name)).toEqual([all[0]?.name]);
    expect(first.next_cursor).toEqual(expect.any(String));
    const second = await near(
      `latitude=35.69&longitude=139.70&radius=1000&limit=20&cursor=${first.next_cursor}`,
    );
    expect(second.places.map((p) => p.name)).toEqual(all.slice(1).map((p) => p.name));
    expect((await get("/v1/nearby?latitude=35.69&longitude=139.70&cursor=1")).status).toBe(400);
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
    const body = (await res.json()) as { places: { name: string }[] };
    expect(body.places.map((p) => p.name)).toEqual(["スターバックス 新宿南口店"]);
  });

  it("bbox を渡すとその範囲の中から引く", async () => {
    const names = async (bbox: string) =>
      (
        (await (await get(`/v1/search?q=スターバックス&bbox=${bbox}`)).json()) as {
          places: { name: string }[];
        }
      ).places.map((p) => p.name);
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
    const body = (await res.json()) as { places: { name: string }[] };
    expect(body.places.map((p) => p.name)).toEqual(["スターバックス 新宿南口店"]);
    expect((await get("/v1/search?q=スターバックス&industry=7671")).status).toBe(400);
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

describe("API キー", () => {
  const check = () => vi.fn(async () => ({ ok: true, tier: "free" }) as const);

  it("入力補助の session を照合に渡し、既存のキャッシュヘッダーを返す", async () => {
    const KEYS = { check: check() };
    const res = await app.request("/v1/autocomplete?q=新宿&session=abc-1234", {}, { ...env, KEYS });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(res.headers.get("Vary")).toBe("Accept-Language");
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
      return { version: "places-20261130-test", tables };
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
