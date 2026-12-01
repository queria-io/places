// 場所検索 API。地名 (都道府県・市区町村・町字)・駅・施設を、入力の途中から引く (README.md)。旧市町村は /v1/places でだけ引ける。
// 応答は Queria の API で共通の形 (snake_case・source・{"error":{"code","message"}})
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { cacheApiFooterCache, type ParquetFile, readWhere } from "@queria-io/fdl-js";
import type { Context } from "hono";
import { cors } from "hono/cors";

import { addresses, withAddresses } from "./address";
import { type Lang, LANGS } from "./type-label";
import { detail, type ErrorCode, errorBody, type PlaceRow, sourceOf, suggestion } from "./answer";
import { MAX_RADIUS, MAX_RADIUS_WITH_POI, nearby, withPoi } from "./nearby";
import { currentPlaceId } from "./place-id";
import { autocomplete, containsAll, searchMode, tooBroad } from "./search";
import { loadTables, type Tables, Unavailable } from "./source";

export type Env = {
  /** 索引のデータセット (handle/name)。data.queria.io/datasets/<DATASET>/ から読む */
  DATASET: string;
  /** data.queria.io (Queria の data-gateway)。無ければふつうの fetch で読む */
  DATA_GATEWAY?: Fetcher;
  /** IP ごとの回数の上限。テストでは無い */
  LIMITER?: RateLimit;
  /** ジオコーダー (住所の候補を引く)。無ければ住所の候補を足さない */
  GEOCODER?: Fetcher;
};

const API_VERSION = "0.1.0";
const MAX_INPUT_LENGTH = 100;
const MAX_LIMIT = 20;
const BATCH_MAX = 100;
const RATE_LIMIT = "1 つの IP アドレスから 1 分に 600 回まで";

/** エラーの code と HTTP のステータス。ジオコーダーと同じく internal は 502 */
const STATUS: Record<ErrorCode, 400 | 404 | 405 | 429 | 502> = {
  invalid_request: 400,
  not_found: 404,
  method_not_allowed: 405,
  rate_limited: 429,
  internal: 502,
};

const NO_PLACE = { ja: "その ID の場所はありません", en: "No place has that ID" };

/** 応答の言語。引数の検査より前の誤り (上限の超過など) でも使うので、URL から直接読む */
const langOf = (c: Context): Lang =>
  new URL(c.req.url).searchParams.get("lang") === "en" ? "en" : "ja";

/** 誤りを返す。文言は lang で選ぶ (ja・en) */
const fail = (c: Context, code: ErrorCode, message: Record<Lang, string>) =>
  c.json(errorBody(code, message[langOf(c)]), STATUS[code], { "Cache-Control": "no-store" });

/** 索引を読む。テストでは手元の Parquet を渡す。waitUntil にはリクエストのあとも続ける処理を渡す */
export type Load = (
  env: Env,
  waitUntil?: (p: Promise<unknown>) => void,
) => Promise<{ version: string; tables: Tables }>;

/**
 * フッターと、中身の変わらないオブジェクト (行グループ・バージョンのファイル) は拠点のキャッシュに置く。
 * キーは置き場からのパスなので、置き場をキャッシュのキーに含める
 */
const fromQueria: Load = ({ DATASET, DATA_GATEWAY: gateway }, waitUntil) =>
  loadTables(
    DATASET,
    {
      fetch: gateway ? (input, init) => gateway.fetch(input, init) : fetch,
    },
    cacheApiFooterCache(
      caches.default,
      `https://fdl.invalid/footer/${encodeURIComponent(DATASET)}/`,
    ),
    waitUntil,
    caches.default,
  );

export const makeApp = (load: Load) => {
  /** リクエストの waitUntil。テストの app.request には ExecutionContext が無い */
  const waitUntilOf = (c: Context) => {
    try {
      const ctx = c.executionCtx;
      return (p: Promise<unknown>) => ctx.waitUntil(p);
    } catch {
      return undefined;
    }
  };
  const tables: Load = async (env, waitUntil) => {
    try {
      return await load(env, waitUntil);
    } catch (e) {
      throw new Unavailable("索引を読めません", { cause: e });
    }
  };
  const app = new OpenAPIHono<{ Bindings: Env }>({
    defaultHook: (result, c) => {
      if (result.success) return undefined;
      const issue = result.error.issues[0];
      return fail(c, "invalid_request", {
        ja: `${issue?.path.join(".") ?? ""}: ${issue?.message ?? ""}`,
        en: `${issue?.path.join(".") ?? ""}: ${issue?.message ?? ""}`,
      });
    },
  });

  app.onError((err, c) => {
    console.error(err);
    if (err instanceof Unavailable)
      return fail(c, "internal", { ja: "索引を読めません", en: "Could not read the index" });
    return fail(c, "internal", {
      ja: "サーバーで問題が起きました",
      en: "Something went wrong on the server",
    });
  });

  app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST"] }));

  // 鍵は呼んだ元の IP。上限は Cloudflare の拠点ごとに数えるので目安
  app.use("/v1/*", async (c, next) => {
    const ip = c.req.header("cf-connecting-ip");
    if (c.env.LIMITER && ip && !(await c.env.LIMITER.limit({ key: ip })).success) {
      return fail(c, "rate_limited", {
        ja: "呼び出しが多すぎます。少し待ってから呼んでください",
        en: "Too many requests. Wait a moment and try again",
      });
    }
    return next();
  });

  const ErrorSchema = z
    .object({ error: z.object({ code: z.string(), message: z.string() }) })
    .openapi("Error");

  const Source = z
    .object({
      dataset: z.string(),
      version: z.string().openapi({ description: "答えに使ったデータのバージョン" }),
      attribution: z
        .array(z.string())
        .openapi({ description: "出典の表示。結果を公開するときは一緒に表示する" }),
    })
    .openapi("Source");

  const Kind = z
    .enum(["prefecture", "city", "former_city", "town", "station", "poi", "address"])
    .openapi({
      description: "address はジオコーダーから足した住所の候補",
    });

  const Suggestion = z
    .object({
      place_id: z.string().nullable().openapi({
        description:
          "場所の ID (UUID)。/v1/places/{place_id} で詳細を引ける。Overture の施設は GERS ID、ほかは元のデータのコードから作る UUID v5。住所の候補のうち番地と丁目は ID を持たず null (住所の文字列と座標を保存する)",
        example: "9e393e15-cdb7-576e-8f7a-667184a7e349",
      }),
      name: z.string(),
      address: z.string().nullable().openapi({ description: "所在地 (都道府県から市区町村まで)" }),
      kind: Kind,
      type: z
        .string()
        .openapi({ description: "場所の種類 (train_station・bus_stop・hospital など)" }),
      type_label: z.string().openapi({
        description:
          "種類の表示名 (駅・ATM・病院など)。言語は lang で選ぶ。同じ名前の候補を見分けるために名前と並べて出す。日本語の表示名の無い種類は英語の表示名",
        example: "駅",
      }),
      lat: z.number(),
      lng: z.number(),
    })
    .openapi("Suggestion");

  const Place = Suggestion.extend({
    country: z.string().openapi({ description: "国 (ISO 3166-1 alpha-2)", example: "JP" }),
    source_type: z.string().openapi({
      description: "出典の種類 (pref・city・town・former・station・school・overture など)",
      example: "station",
    }),
    source_id: z.string().openapi({
      description: "出典でのコード (駅のグループコード、Overture の GERS ID など)",
      example: "003766",
    }),
    reading: z.string().nullable().openapi({ description: "読み (カタカナ)" }),
    lg_code: z
      .string()
      .nullable()
      .openapi({ description: "所在する市区町村の地方公共団体コード (6 桁、検査数字つき)" }),
    lines: z.array(z.string()).nullable().openapi({ description: "駅の路線" }),
  }).openapi("Place");

  const errors = (codes: (400 | 404 | 429 | 502)[]) =>
    Object.fromEntries(
      codes.map((code) => [
        code,
        {
          content: { "application/json": { schema: ErrorSchema } },
          description: {
            400: "パラメータが不正",
            404: "その ID の場所が無い",
            429: `リクエストの回数が上限 (${RATE_LIMIT}) を超えた`,
            502: "索引を読めない",
          }[code],
        },
      ]),
    );

  const number = (name: string, min: number, max: number) =>
    z
      .string()
      .regex(/^-?\d+(\.\d+)?$/)
      .transform(Number)
      .pipe(z.number().min(min).max(max))
      .optional()
      .openapi({ param: { name, in: "query" }, type: "number" } as never);

  const typeParam = z
    .preprocess(
      (v) => (v === undefined || Array.isArray(v) ? v : [v]),
      z.array(z.string()).optional(),
    )
    .openapi({
      param: { name: "type", in: "query", style: "form", explode: true },
      type: "array",
      items: { type: "string" },
      description: "この種類の場所だけを返す。type=train_station&type=bus_stop のように繰り返す",
    } as never);

  const langParam = z
    .enum(LANGS)
    .optional()
    .openapi({
      param: { name: "lang", in: "query" },
      description:
        "応答の言語 (ja・en)。既定は ja。今は種類の表示名 (type_label) と誤りの文言に効く。場所の名前・所在地は、その言語のデータが無いので日本語のまま。出典 (attribution) は出典の求める表記なので日本語のまま",
    } as never);

  const limitParam = (fallback: number) =>
    z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(MAX_LIMIT))
      .optional()
      .openapi({
        param: { name: "limit", in: "query" },
        type: "integer",
        description: `1〜${MAX_LIMIT}。既定は ${fallback}`,
      } as never);

  const autocompleteRoute = createRoute({
    method: "get",
    path: "/v1/autocomplete",
    summary: "入力の途中から場所の候補を返す",
    description:
      "地名・駅・施設を、入力の途中・ひらがなの読み・表記の揺れ (ヶとケ、全角と半角など) から引く。空白で区切った複数の語は、1 つの語で引き、ほかの語が名前か所在地に含まれる候補に絞る。lat と lng を渡すと、近い候補を先に並べる。住所の途中 (「千代田区紀尾井町1」) は Queria Geocoder の /v1/autocomplete で引き、場所の候補の後ろに kind が address の候補として足す (同じ都道府県・市区町村・町字は 1 件にする)",
    request: {
      query: z.object({
        q: z
          .string()
          .trim()
          .min(1)
          .max(MAX_INPUT_LENGTH)
          .openapi({
            example: "しんじゅく",
            description: `入力の途中。${MAX_INPUT_LENGTH} 文字まで`,
          }),
        lat: number("lat", -90, 90),
        lng: number("lng", -180, 180),
        type: typeParam,
        limit: limitParam(10),
        lang: langParam,
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({ places: z.array(Suggestion), source: Source })
              .openapi("AutocompleteResponse"),
          },
        },
        description: "候補を並べた順に返す",
      },
      ...errors([400, 429, 502]),
    },
  });

  app.openapi(autocompleteRoute, async (c) => {
    const { q, lat, lng, type, limit, lang } = c.req.valid("query");
    if ((lat === undefined) !== (lng === undefined)) {
      return fail(c, "invalid_request", {
        ja: "lat と lng は両方渡してください",
        en: "Pass both lat and lng",
      }) as never;
    }
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const n = limit ?? 10;
    const [found, addressed] = await Promise.all([
      autocomplete(t, {
        input: q,
        near: lat !== undefined && lng !== undefined ? { lat, lng } : undefined,
        types: type,
        limit: n,
      }),
      addresses(c.env.GEOCODER, q, n, type),
    ]);
    const places = withAddresses(found, addressed, n);
    return c.json(
      {
        places: places.map((p) => suggestion(p, lang)),
        source: sourceOf(version, places),
      },
      200,
      { "Cache-Control": "public, max-age=300" },
    );
  });

  const searchRoute = createRoute({
    method: "get",
    path: "/v1/search",
    summary: "文字で場所を検索し、近い順に寄せて返す",
    description:
      "/v1/autocomplete と同じ索引 (名前・読み・名前の途中の語の頭から) で引き、住所の候補も同じく後ろに足す。lat と lng を渡すと、近さを autocomplete より強く効かせて並べる (距離 10 倍ごとに 2 点)",
    request: {
      query: z.object({
        q: z
          .string()
          .trim()
          .min(1)
          .max(MAX_INPUT_LENGTH)
          .openapi({
            example: "附属病院",
            description: `検索する文字。${MAX_INPUT_LENGTH} 文字まで`,
          }),
        lat: number("lat", -90, 90),
        lng: number("lng", -180, 180),
        type: typeParam,
        limit: limitParam(10),
        lang: langParam,
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({ places: z.array(Suggestion), source: Source })
              .openapi("SearchResponse"),
          },
        },
        description: "並べた順",
      },
      ...errors([400, 429, 502]),
    },
  });

  app.openapi(searchRoute, async (c) => {
    const { q, lat, lng, type, limit, lang } = c.req.valid("query");
    if ((lat === undefined) !== (lng === undefined)) {
      return fail(c, "invalid_request", {
        ja: "lat と lng は両方渡してください",
        en: "Pass both lat and lng",
      }) as never;
    }
    const near = lat !== undefined && lng !== undefined ? { lat, lng } : undefined;
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const mode = searchMode(near !== undefined);
    // 「公園」のようによくある語は、中心があれば周りの場所から名前に含むものを近い順に返す
    // (前もって並べた上位の候補は中心を見ていないため)
    // 周りの場所は読みを持たないので、ひらがなの入力などで 1 件も当たらなければ索引から引き直す
    const around =
      near && (await tooBroad(t, q, mode))
        ? await nearby(await t.near(), {
            center: near,
            radius: MAX_RADIUS_WITH_POI,
            types: type,
            match: (p) => containsAll(p, q),
            limit: limit ?? 10,
          })
        : [];
    const [found, addressed] = await Promise.all([
      around.length > 0
        ? around
        : autocomplete(t, { input: q, near, types: type, limit: limit ?? 10 }, mode),
      addresses(c.env.GEOCODER, q, limit ?? 10, type),
    ]);
    const places = withAddresses(found, addressed, limit ?? 10);
    return c.json(
      {
        places: places.map((p) => suggestion(p, lang)),
        source: sourceOf(version, places),
      },
      200,
      { "Cache-Control": "public, max-age=300" },
    );
  });

  const nearbyRoute = createRoute({
    method: "get",
    path: "/v1/nearby",
    summary: "座標の周りの場所を近い順に返す",
    description: `中心から半径 radius (m) の中の場所を近い順に返す。最寄りの駅は type=train_station、避難場所は type=evacuation_site のように種類で絞る。半径は ${MAX_RADIUS} m まで。公的な一覧に無い種類 (飲食店など) を含むとき (type を渡さないときも) は ${MAX_RADIUS_WITH_POI} m まで`,
    request: {
      query: z.object({
        lat: number("lat", -90, 90),
        lng: number("lng", -180, 180),
        radius: z
          .string()
          .regex(/^\d+$/)
          .transform(Number)
          .pipe(z.number().int().min(1).max(MAX_RADIUS))
          .optional()
          .openapi({
            param: { name: "radius", in: "query" },
            type: "integer",
            description: "半径 (m)。既定は 500",
          } as never),
        type: typeParam,
        limit: limitParam(10),
        lang: langParam,
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({
                places: z.array(
                  Suggestion.extend({
                    distance_m: z.number().int().openapi({ description: "中心からの距離 (m)" }),
                  }),
                ),
                source: Source,
              })
              .openapi("NearbyResponse"),
          },
        },
        description: "近い順",
      },
      ...errors([400, 429, 502]),
    },
  });

  app.openapi(nearbyRoute, async (c) => {
    const { lat, lng, radius = 500, type, limit, lang } = c.req.valid("query");
    if (lat === undefined || lng === undefined) {
      return fail(c, "invalid_request", {
        ja: "lat と lng を渡してください",
        en: "Pass lat and lng",
      }) as never;
    }
    if (withPoi(type) && radius > MAX_RADIUS_WITH_POI) {
      return fail(c, "invalid_request", {
        ja: `公的な一覧に無い種類を含むときの radius は ${MAX_RADIUS_WITH_POI} m までです`,
        en: `radius is at most ${MAX_RADIUS_WITH_POI} m when the types include places outside the public lists`,
      }) as never;
    }
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const places = await nearby(await t.near(), {
      center: { lat, lng },
      radius,
      types: type,
      limit: limit ?? 10,
    });
    return c.json(
      {
        places: places.map((p) => ({ ...suggestion(p, lang), distance_m: p.distance_m })),
        source: sourceOf(version, places),
      },
      200,
      { "Cache-Control": "public, max-age=300" },
    );
  });

  const readPlaces = async (files: ParquetFile[], ids: string[]): Promise<Map<string, PlaceRow>> =>
    new Map(
      (await Promise.all(files.map((f) => readWhere<PlaceRow>(f, "place_id", { in: ids }))))
        .flat()
        .map((p) => [p.place_id, p]),
    );

  const placeRoute = createRoute({
    method: "get",
    path: "/v1/places/{place_id}",
    summary: "ID から場所の詳細を返す",
    request: {
      params: z.object({
        place_id: z
          .string()
          .min(1)
          .max(100)
          .openapi({
            param: { name: "place_id", in: "path" },
            example: "9e393e15-cdb7-576e-8f7a-667184a7e349",
          } as never),
      }),
      query: z.object({ lang: langParam }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.object({ place: Place, source: Source }).openapi("PlaceResponse"),
          },
        },
        description: "場所の詳細",
      },
      ...errors([404, 429, 502]),
    },
  });

  app.openapi(placeRoute, async (c) => {
    const id = await currentPlaceId(c.req.valid("param").place_id);
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const p = (await readPlaces(await t.place(), [id])).get(id);
    if (!p) return fail(c, "not_found", NO_PLACE) as never;
    return c.json(
      { place: detail(p, c.req.valid("query").lang), source: sourceOf(version, [p]) },
      200,
      {
        "Cache-Control": "public, max-age=300",
      },
    );
  });

  const batchRoute = createRoute({
    method: "post",
    path: "/v1/places/batch",
    summary: "ID から場所の詳細をまとめて返す",
    description: `ID を 1 回に ${BATCH_MAX} 件まで JSON の place_ids で渡す。結果は渡した ID と同じ順・同じ数で返し、無い ID はその要素を error にする`,
    request: {
      query: z.object({ lang: langParam }),
      body: {
        content: {
          "application/json": {
            schema: z
              .object({ place_ids: z.array(z.string().min(1).max(100)).min(1).max(BATCH_MAX) })
              .openapi("PlacesBatchRequest"),
          },
        },
      },
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({
                results: z.array(z.union([z.object({ place: Place }), ErrorSchema])),
                source: Source,
              })
              .openapi("PlacesBatchResponse"),
          },
        },
        description: "渡した ID と同じ順・同じ数",
      },
      ...errors([400, 429, 502]),
    },
  });

  app.openapi(batchRoute, async (c) => {
    const ids = await Promise.all(c.req.valid("json").place_ids.map(currentPlaceId));
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const found = await readPlaces(await t.place(), [...new Set(ids)]);
    return c.json(
      {
        results: ids.map((id) => {
          const p = found.get(id);
          return p
            ? { place: detail(p, c.req.valid("query").lang) }
            : errorBody("not_found", NO_PLACE[langOf(c)]);
        }),
        source: sourceOf(version, [...found.values()]),
      },
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "Queria Places Search",
      version: API_VERSION,
      description: [
        "日本の地名 (都道府県・市区町村・町字)・駅・施設を引く無料の API。合併などで無くなった旧市町村は検索に出さず、/v1/places/{place_id} でだけ引ける。API キーは不要。",
        [
          "- `GET /v1/autocomplete`: 入力の途中から候補を返す",
          "- `GET /v1/search`: 文字で場所を検索し、近い順に寄せて返す",
          "- `GET /v1/nearby`: 座標の周りの場所を近い順に返す",
          "- `GET /v1/places/{place_id}`: ID から詳細を返す",
          `- \`POST /v1/places/batch\`: ID から詳細を ${BATCH_MAX} 件までまとめて返す`,
        ].join("\n"),
        `${RATE_LIMIT}。結果を公開するときは \`source.attribution\` の出典も表示する。`,
        "場所の ID は、元のデータのコード (駅・町字・学校・避難場所・Overture の ID) か、市区町村コードと名前 (医療機関・公共施設・福祉施設は一覧の住所も) から作る。データを更新しても同じ場所は同じ ID のままで、名前か市区町村 (と住所) が変わったときだけ変わる。",
        "`info.version` はセマンティックバージョニングで付ける。1.0.0 より前は互換性を約束しない。",
      ].join("\n\n"),
    },
  });

  // 仕様書 (/openapi.json) を人が読める形で出す。項目の説明は手で書かず、仕様書から作る
  const DOCS_HTML = `<!doctype html>
  <html lang="ja">
  <head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Queria Places Search API</title>
  </head>
  <body>
  <script id="api-reference" data-url="/openapi.json"></script>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.74.0"></script>
  </body>
  </html>`;

  app.get("/", (c) => c.redirect("/docs", 302));
  app.get("/docs", (c) => c.html(DOCS_HTML, 200, { "Cache-Control": "public, max-age=3600" }));

  // 決まったパスに別のメソッドで来たら 405 (仕様書のメソッドを Allow に入れる)
  for (const [path, allow] of [
    ["/v1/autocomplete", "GET"],
    ["/v1/search", "GET"],
    ["/v1/nearby", "GET"],
    ["/v1/places/batch", "POST"],
    ["/v1/places/:place_id", "GET"],
  ] as const) {
    app.all(path, (c) => {
      c.header("Allow", allow);
      return fail(c, "method_not_allowed", { ja: `${allow} で呼んでください`, en: `Use ${allow}` });
    });
  }

  app.notFound((c) => fail(c, "not_found", { ja: "見つかりません", en: "Not found" }));
  return app;
};

export default makeApp(fromQueria);
