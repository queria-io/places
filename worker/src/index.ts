// 場所検索 API。地名 (都道府県・市区町村・町字)・駅・施設を、入力の途中から引く (README.md)。旧市町村は /v1/places でだけ引ける。
// 応答は Queria の API で共通の形 (snake_case・source・{"error":{"code","message"}})
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { cacheApiFooterCache, type ParquetFile, readWhere } from "@queria-io/fdl";
import type { Context } from "hono";
import { cors } from "hono/cors";

import {
  detail,
  type ErrorCode,
  errorBody,
  LANGUAGES,
  languageOf,
  type PlaceRow,
  sourceOf,
  suggestion,
} from "./answer";
import { checkKey, type KeyService } from "./keys";
import { type Bbox, bboxCircle, MAX_RADIUS, MAX_RADIUS_WITH_POI, nearby, withPoi } from "./nearby";
import { currentPlaceId } from "./place-id";
import { autocomplete, containsAll, searchMode, tooBroad } from "./search";
import { loadTables, type Tables, Unavailable } from "./source";
import { PLACE_TYPES } from "./types";

export type Env = {
  /** 索引のデータセット (handle/name)。DATA が無ければ data.queria.io/datasets/<DATASET>/ から読む */
  DATASET: string;
  /** 索引を写した自分の R2 バケット (セルフホスト)。datasets/<DATASET>/ の下に置く。あれば data.queria.io を読まない */
  DATA?: R2Bucket;
  /** data.queria.io (Queria の data-gateway)。無ければふつうの fetch で読む */
  DATA_GATEWAY?: Fetcher;
  /** Queria の API トークン (任意、secret)。DATA_GATEWAY が無いときに名乗り、data.queria.io の上限をトークンごとにする */
  QUERIA_TOKEN?: string;
  /** API キーの照合と回数の上限 (src/keys.ts)。無ければ照合しない (セルフホスト・テスト・手元) */
  KEYS?: KeyService;
  /** ジオコーダー (住所の候補を引く)。無ければ住所の候補を足さない */
};

const API_VERSION = "0.1.0";
const MAX_INPUT_LENGTH = 100;
const MAX_LIMIT = 20;
const BATCH_MAX = 100;
/** ページ送りで飛ばせる件数の上限 */
const MAX_OFFSET = 10_000;
const RATE_LIMIT =
  "無料のキーは 1 分に 300 回・1 日 5 万回、Pro のキーは 1 分に 3,000 回、キーなしは IP アドレスごとに 1 分に 10 回・1 日 100 回まで";

/** エラーの code と HTTP のステータス。ジオコーダーと同じく internal は 502 */
const STATUS: Record<ErrorCode, 400 | 401 | 403 | 404 | 405 | 429 | 502> = {
  invalid_request: 400,
  invalid_key: 401,
  key_suspended: 403,
  origin_not_allowed: 403,
  not_found: 404,
  method_not_allowed: 405,
  rate_limited: 429,
  internal: 502,
};

const fail = (c: Context, code: ErrorCode, message: string) =>
  c.json(errorBody(code, message), STATUS[code], { "Cache-Control": "no-store" });

/** 索引を読む。テストでは手元の Parquet を渡す。waitUntil にはリクエストのあとも続ける処理を渡す */
export type Load = (
  env: Env,
  waitUntil?: (p: Promise<unknown>) => void,
) => Promise<{ version: string; tables: Tables }>;

/**
 * フッターと、中身の変わらないオブジェクト (行グループ・バージョンのファイル) は拠点のキャッシュに置く。
 * キーは置き場からのパスなので、置き場をキャッシュのキーに含める
 */
const fromQueria: Load = (
  { DATASET, DATA: bucket, DATA_GATEWAY: gateway, QUERIA_TOKEN: token },
  waitUntil,
) =>
  loadTables(
    DATASET,
    bucket ??
      (gateway
        ? { fetch: (input, init) => gateway.fetch(input, init) }
        : { headers: token ? { Authorization: `Bearer ${token}` } : {} }),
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
      return fail(c, "invalid_request", `${issue?.path.join(".") ?? ""}: ${issue?.message ?? ""}`);
    },
  });

  app.onError((err, c) => {
    console.error(err);
    if (err instanceof Unavailable) return fail(c, "internal", "索引を読めません");
    return fail(c, "internal", "サーバーで問題が起きました");
  });

  app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST"] }));

  // API キーと Origin を照合し、回数の上限を数える (src/keys.ts)。索引を読む前に断る
  app.use("/v1/*", async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    const checked = await checkKey(c.env.KEYS, "places", c.req.raw);
    if (!checked.ok) return fail(c, checked.code, checked.message);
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
    .enum(["prefecture", "city", "former_city", "town", "station", "poi"])
    .openapi({ description: "場所の区分" });

  const Suggestion = z
    .object({
      place_id: z.string().openapi({
        description:
          "場所の ID (UUID)。/v1/places/{place_id} で詳細を引ける。Overture の施設は GERS ID、ほかは元のデータのコードから作る UUID v5",
        example: "9e393e15-cdb7-576e-8f7a-667184a7e349",
      }),
      name: z.string(),
      address: z.string().nullable().openapi({
        description:
          "所在地 (都道府県から市区町村まで)。language が en なら「Chiyoda-ku, Tokyo」のようなローマ字 (無い場所は日本語)",
      }),
      kind: Kind,
      type: z.string().openapi({
        description:
          "場所の種類 (train_station・bus_stop・hospital など)。一覧は /v1/types。店・施設は Overture の basic_category",
      }),
      type_label: z.string().openapi({ description: "種類の表示名", example: "駅" }),
      lat: z.number(),
      lng: z.number(),
    })
    .openapi("Suggestion");

  const Place = Suggestion.extend({
    country: z.string().openapi({ description: "国 (ISO 3166-1 alpha-2)", example: "JP" }),
    source_type: z.string().openapi({
      description: "出典の種類 (pref・city・town・former・station・school・overture・poi など)",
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
    phone: z.string().nullable().openapi({
      description:
        "電話番号。営業許可の台帳にあればそれ、無ければ Overture の 1 件目。店と施設のほかは null",
    }),
    websites: z
      .array(z.string())
      .nullable()
      .openapi({ description: "Web サイトの URL (Overture)" }),
    brand: z.string().nullable().openapi({
      description: "ブランド名。各社の公式の店舗一覧 (AllThePlaces) と対応の付いた店だけ",
      example: "スターバックス",
    }),
    industry_code: z.string().nullable().openapi({
      description: "日本標準産業分類の中分類 (2 桁)",
      example: "76",
    }),
    industry_detail_code: z.string().nullable().openapi({
      description:
        "日本標準産業分類 (平成 25 年改定) の細分類 (4 桁)。経済センサス‐活動調査 (令和 3 年) と同じ改定",
      example: "7671",
    }),
    industry_detail_name: z.string().nullable().openapi({
      description: "細分類の名称",
      example: "喫茶店",
    }),
    opening_hours: z.string().nullable().openapi({
      description:
        "営業時間。各社の公式の店舗一覧 (AllThePlaces) と対応の付いた店だけ。OpenStreetMap の opening_hours の書式",
      example: "Mo-Su 07:00-22:00",
    }),
    wikidata_id: z.string().nullable().openapi({
      description: "Wikidata の項目の ID。対応する項目のある施設だけ",
      example: "Q733748",
    }),
    photos: z
      .array(
        z.object({
          url: z
            .string()
            .openapi({ description: "Wikimedia Commons の縮小画像 (幅 640px) の URL" }),
          width: z.number().nullable().openapi({ description: "縮小画像の幅 (ピクセル)" }),
          height: z.number().nullable().openapi({ description: "縮小画像の高さ (ピクセル)" }),
          author: z.string().nullable().openapi({ description: "作者" }),
          license: z
            .string()
            .nullable()
            .openapi({ description: "ライセンス", example: "CC BY-SA 4.0" }),
          license_url: z.string().nullable().openapi({ description: "ライセンスの URL" }),
          source_url: z
            .string()
            .nullable()
            .openapi({ description: "Wikimedia Commons のファイルのページ" }),
        }),
      )
      .openapi({
        description:
          "写真。Wikidata の項目の画像 (Wikimedia Commons)。表示するときは author・license・source_url を画像の近くに出す (多くのライセンスの条件)。人が写っている印のある画像は返さない。写真の無い場所は空の配列",
      }),
  }).openapi("Place");

  const errors = (codes: (400 | 404 | 429 | 502)[]) =>
    Object.fromEntries(
      [...codes, ...([401, 403] as const)].map((code) => [
        code,
        {
          content: { "application/json": { schema: ErrorSchema } },
          description: {
            400: "パラメータが不正",
            401: "API キーが正しくない (invalid_key)",
            403: "キーが止められている (key_suspended) か、キーに登録していない Origin から呼んだ (origin_not_allowed)",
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
      description:
        "この種類の場所だけを返す。type=train_station&type=bus_stop のように繰り返す。" +
        "人のいない設備 (/v1/types の unattended が true: 自動販売機・ATM・駐車場など) は、ここで名指ししたときだけ返す",
    } as never);

  const excludeTypeParam = z
    .preprocess(
      (v) => (v === undefined || Array.isArray(v) ? v : [v]),
      z.array(z.string()).optional(),
    )
    .openapi({
      param: { name: "exclude_type", in: "query", style: "form", explode: true },
      type: "array",
      items: { type: "string" },
      description:
        "この種類の場所を除く。exclude_type=bus_stop&exclude_type=parking のように繰り返す",
    } as never);

  const includeUnlistedParam = z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional()
    .openapi({
      param: { name: "include_unlisted", in: "query" },
      type: "boolean",
      description:
        "true のとき、食品営業許可の台帳がある市区町村で台帳に載っていない、地図データだけの飲食店も返す。" +
        "既定 (false) では返さない (閉店や重複が多いため)",
    } as never);

  const bboxParam = z
    .string()
    .transform((v) => v.split(",").map((x) => (x.trim() === "" ? Number.NaN : Number(x))))
    .pipe(
      z
        .tuple([
          z.number().min(-180).max(180),
          z.number().min(-90).max(90),
          z.number().min(-180).max(180),
          z.number().min(-90).max(90),
        ])
        .refine(([w, s, e, n]) => w < e && s < n, "西端 < 東端、南端 < 北端にしてください"),
    )
    .optional()
    .openapi({
      param: { name: "bbox", in: "query" },
      example: "139.695,35.685,139.705,35.695",
      description:
        "範囲 (西端の経度,南端の緯度,東端の経度,北端の緯度。GeoJSON の bbox と同じ順)。地図の表示範囲の中の場所だけを返すときに使う。" +
        `中央から角までが ${MAX_RADIUS} m まで、公的な一覧に無い種類を含むときは ${MAX_RADIUS_WITH_POI} m まで`,
    } as never);

  /** 範囲を読める広さか。広すぎればエラーの文を返す */
  const tooWide = (bbox: Bbox, type?: readonly string[]): string | undefined => {
    const max = withPoi(type) ? MAX_RADIUS_WITH_POI : MAX_RADIUS;
    return bboxCircle(bbox).radius > max
      ? `bbox が広すぎます。中央から角までを ${max} m 以内にしてください`
      : undefined;
  };

  const industryParam = z
    .string()
    .regex(/^\d{2,4}$/)
    .optional()
    .openapi({
      param: { name: "industry", in: "query" },
      example: "7671",
      description:
        "日本標準産業分類 (平成 25 年改定) のコードで絞る。2 桁は中分類、3 桁は小分類、4 桁は細分類。産業分類の付いた店と施設だけが当たる。細分類の付いていない店 (屋号だけの飲食店など) は 2 桁でだけ当たる",
    } as never);

  const languageParam = z
    .enum(LANGUAGES)
    .optional()
    .openapi({
      param: { name: "language", in: "query" },
      example: "en",
      description:
        "名前を返す言語 (ja・en・zh-Hans・zh-Hant・ko)。省くと Accept-Language に合わせ、それも無ければ en。" +
        "ja のほかは Wikidata の名前で、その言語の名前が無い場所は日本語の名前を返す。入力はどの言語でも引ける",
    } as never);

  /** 言語で答えが変わるので、キャッシュは Accept-Language ごとに分ける */
  const CACHED = { "Cache-Control": "public, max-age=300", Vary: "Accept-Language" };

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
      "地名・駅・施設を、入力の途中・ひらがなの読み・表記の揺れ (ヶとケ、全角と半角など) から引く。空白で区切った複数の語は、1 つの語で引き、ほかの語が名前か所在地に含まれる候補に絞る。lat と lng を渡すと、近い候補を先に並べる。都道府県・市区町村・町字は返すが、丁目・番地までの住所の途中 (「千代田区紀尾井町1」) は返さない。住所も出す検索欄は、Queria Geocoder の /v1/autocomplete を並べて呼び、届いた候補を後ろに足す",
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
        exclude_type: excludeTypeParam,
        include_unlisted: includeUnlistedParam,
        limit: limitParam(10),
        language: languageParam,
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
    const {
      q,
      lat,
      lng,
      type,
      exclude_type: exclude,
      include_unlisted: includeUnlisted,
      limit,
    } = c.req.valid("query");
    const language = languageOf(c.req.valid("query").language, c.req.header("Accept-Language"));
    if ((lat === undefined) !== (lng === undefined)) {
      return fail(c, "invalid_request", "lat と lng は両方渡してください") as never;
    }
    const started = Date.now();
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const setup = Date.now();
    const n = limit ?? 10;
    const found = await autocomplete(t, {
      input: q,
      near: lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : undefined,
      types: type,
      excludeTypes: exclude,
      includeUnlisted,
      limit: n,
    });
    // 入力そのものは残さない (利用者の打った文字)。長さと内訳の時間だけ
    console.log(
      JSON.stringify({
        autocomplete: true,
        wall_ms: Date.now() - started,
        setup_ms: setup - started,
        input_length: [...q].length,
        near: lat !== undefined,
        found: found.length,
      }),
    );
    return c.json(
      {
        places: found.map((p) => suggestion(p, language)),
        source: sourceOf(version, found),
      },
      200,
      CACHED,
    );
  });

  const searchRoute = createRoute({
    method: "get",
    path: "/v1/search",
    summary: "文字で場所を検索し、近い順に寄せて返す",
    description: `/v1/autocomplete と同じ索引 (名前・読み・名前の途中の語の頭から) で引く。住所の候補は足さない (autocomplete と同じ)。lat と lng を渡すと、近さを autocomplete より強く効かせて並べる (距離 10 倍ごとに 2 点)。industry を渡すと、中心から ${MAX_RADIUS_WITH_POI} m の中で名前か所在地に語を含み、その産業分類の付いた場所を近い順に返す (lat と lng か bbox が要る)。bbox を渡すと、その範囲の中で名前か所在地に語を含む場所を範囲の中央に近い順に返す。周りの場所から引くときは読みでは引かない`,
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
        bbox: bboxParam,
        type: typeParam,
        exclude_type: excludeTypeParam,
        include_unlisted: includeUnlistedParam,
        industry: industryParam,
        limit: limitParam(10),
        language: languageParam,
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
    const {
      q,
      lat,
      lng,
      bbox,
      type,
      exclude_type: exclude,
      include_unlisted: includeUnlisted,
      industry,
      limit,
    } = c.req.valid("query");
    const language = languageOf(c.req.valid("query").language, c.req.header("Accept-Language"));
    if ((lat === undefined) !== (lng === undefined)) {
      return fail(c, "invalid_request", "lat と lng は両方渡してください") as never;
    }
    const near =
      lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : undefined;
    if (near !== undefined && bbox !== undefined) {
      return fail(c, "invalid_request", "lat・lng と bbox はどちらかだけ渡してください") as never;
    }
    if (industry !== undefined && near === undefined && bbox === undefined) {
      return fail(
        c,
        "invalid_request",
        "industry で絞るときは lat と lng か bbox を渡してください",
      ) as never;
    }
    const wide = bbox && tooWide(bbox, type);
    if (wide) return fail(c, "invalid_request", wide) as never;
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    // 範囲か産業分類で絞るときは、周りの場所から名前か所在地に語を含むものを近い順に返す
    // (検索キーの索引は座標と産業分類を持たない)
    const area = bbox
      ? { ...bboxCircle(bbox), bbox }
      : industry !== undefined && near !== undefined
        ? { center: near, radius: MAX_RADIUS_WITH_POI }
        : undefined;
    if (area !== undefined) {
      const places = await nearby(await t.near(), {
        ...area,
        types: type,
        excludeTypes: exclude,
        includeUnlisted,
        industry,
        match: (p) => containsAll(p, q),
        limit: limit ?? 10,
      });
      return c.json(
        { places: places.map((p) => suggestion(p, language)), source: sourceOf(version, places) },
        200,
        CACHED,
      );
    }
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
            excludeTypes: exclude,
            includeUnlisted,
            match: (p) => containsAll(p, q),
            limit: limit ?? 10,
          })
        : [];
    const places =
      around.length > 0
        ? around
        : await autocomplete(
            t,
            {
              input: q,
              near,
              types: type,
              excludeTypes: exclude,
              includeUnlisted,
              limit: limit ?? 10,
            },
            mode,
          );
    return c.json(
      {
        places: places.map((p) => suggestion(p, language)),
        source: sourceOf(version, places),
      },
      200,
      CACHED,
    );
  });

  const nearbyRoute = createRoute({
    method: "get",
    path: "/v1/nearby",
    summary: "座標の周りの場所を近い順に返す",
    description: `中心から半径 radius (m) の中の場所を近い順に返す。最寄りの駅は type=train_station、避難場所は type=evacuation_site のように種類で絞る。industry=7671 (喫茶店) のように日本標準産業分類でも絞れる。半径は ${MAX_RADIUS} m まで。公的な一覧に無い種類 (飲食店など) を含むとき (type を渡さないときも) は ${MAX_RADIUS_WITH_POI} m まで。lat・lng・radius の代わりに bbox を渡すと、地図の表示範囲の中の場所を範囲の中央に近い順に返す。続きは応答の next_page_token を page_token に渡して引く`,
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
        bbox: bboxParam,
        type: typeParam,
        exclude_type: excludeTypeParam,
        include_unlisted: includeUnlistedParam,
        industry: industryParam,
        limit: limitParam(10),
        language: languageParam,
        page_token: z
          .string()
          .regex(/^\d+$/)
          .transform(Number)
          .pipe(z.number().int().min(0).max(MAX_OFFSET))
          .optional()
          .openapi({
            param: { name: "page_token", in: "query" },
            description:
              "前の応答の next_page_token。ほかのパラメーターは前と同じにする。中身の形に頼らない",
          } as never),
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
                next_page_token: z.string().nullable().openapi({
                  description: "続きがあれば、page_token に渡す値。無ければ null",
                }),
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
    const q = c.req.valid("query");
    const language = languageOf(c.req.valid("query").language, c.req.header("Accept-Language"));
    const { lat, lng, bbox, type, industry } = q;
    if (bbox !== undefined && (lat !== undefined || lng !== undefined || q.radius !== undefined)) {
      return fail(
        c,
        "invalid_request",
        "bbox と lat・lng・radius はどちらかだけ渡してください",
      ) as never;
    }
    const radius = q.radius ?? 500;
    const area =
      bbox !== undefined
        ? { ...bboxCircle(bbox), bbox }
        : lat !== undefined && lng !== undefined
          ? { center: { latitude: lat, longitude: lng }, radius }
          : undefined;
    if (area === undefined) {
      return fail(c, "invalid_request", "lat と lng か bbox を渡してください") as never;
    }
    const wide = bbox && tooWide(bbox, type);
    if (wide) return fail(c, "invalid_request", wide) as never;
    if (bbox === undefined && withPoi(type) && radius > MAX_RADIUS_WITH_POI) {
      return fail(
        c,
        "invalid_request",
        `公的な一覧に無い種類を含むときの radius は ${MAX_RADIUS_WITH_POI} m までです`,
      ) as never;
    }
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const [offset, n] = [q.page_token ?? 0, q.limit ?? 10];
    // 1 件多く読み、続きがあるかを見る
    const found = await nearby(await t.near(), {
      ...area,
      types: type,
      excludeTypes: q.exclude_type,
      includeUnlisted: q.include_unlisted,
      industry,
      limit: offset + n + 1,
    });
    const places = found.slice(offset, offset + n);
    return c.json(
      {
        places: places.map((p) => ({ ...suggestion(p, language), distance_m: p.distance_m })),
        next_page_token:
          found.length > offset + n && offset + n <= MAX_OFFSET ? String(offset + n) : null,
        source: sourceOf(version, places),
      },
      200,
      CACHED,
    );
  });

  const readPlaces = async (files: ParquetFile[], ids: string[]): Promise<Map<string, PlaceRow>> =>
    new Map(
      (await Promise.all(files.map((f) => readWhere<PlaceRow>(f, "place_id", { in: ids }))))
        .flat()
        .map((p) => [p.place_id, p]),
    );

  const PlaceTypeSchema = z
    .object({
      type: z.string().openapi({ example: "train_station" }),
      label: z.string().openapi({ description: "表示名", example: "駅" }),
      defined_by: z.string().openapi({
        example: "overture",
        description:
          "種類を定義したところ。overture は Overture Maps の basic_category、queria は Queria が足した種類",
      }),
      listed: z.boolean().openapi({
        description:
          "公的な一覧 (駅・学校・医療機関など) から作った場所だけが持つ種類。true の種類だけで絞った /v1/nearby は半径 " +
          `${MAX_RADIUS} m まで使える`,
      }),
      unattended: z.boolean().openapi({
        description:
          "人のいない設備 (自動販売機・ATM・駐車場・証明写真機など)。true の種類は type で名指ししたときだけ返す",
      }),
      description: z
        .string()
        .nullable()
        .openapi({ description: "どの出典のどの場所に付くか。Overture の種類は null" }),
    })
    .openapi("PlaceType");

  const typesRoute = createRoute({
    method: "get",
    path: "/v1/types",
    summary: "場所の種類の一覧を返す",
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.object({ types: z.array(PlaceTypeSchema) }).openapi("TypesResponse"),
          },
        },
        description: "場所の種類の一覧。type パラメーターと応答の type はこのどれか",
      },
      ...errors([429]),
    },
  });

  app.openapi(typesRoute, (c) =>
    c.json({ types: [...PLACE_TYPES] }, 200, { "Cache-Control": "public, max-age=3600" }),
  );

  const placeRoute = createRoute({
    method: "get",
    path: "/v1/places/{place_id}",
    summary: "ID から場所の詳細を返す",
    request: {
      query: z.object({ language: languageParam }),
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
    const language = languageOf(c.req.valid("query").language, c.req.header("Accept-Language"));
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const p = (await readPlaces(await t.place(), [id])).get(id);
    if (!p) return fail(c, "not_found", "その ID の場所はありません") as never;
    return c.json({ place: detail(p, language), source: sourceOf(version, [p]) }, 200, CACHED);
  });

  const batchRoute = createRoute({
    method: "post",
    path: "/v1/places/batch",
    summary: "ID から場所の詳細をまとめて返す",
    description: `ID を 1 回に ${BATCH_MAX} 件まで JSON の place_ids で渡す。結果は渡した ID と同じ順・同じ数で返し、無い ID はその要素を error にする`,
    request: {
      query: z.object({ language: languageParam }),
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
    const language = languageOf(c.req.valid("query").language, c.req.header("Accept-Language"));
    const { version, tables: t } = await tables(c.env, waitUntilOf(c));
    const found = await readPlaces(await t.place(), [...new Set(ids)]);
    return c.json(
      {
        results: ids.map((id) => {
          const p = found.get(id);
          return p
            ? { place: detail(p, language) }
            : errorBody("not_found", "その ID の場所はありません");
        }),
        source: sourceOf(version, [...found.values()]),
      },
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.openAPIRegistry.registerComponent("securitySchemes", "ApiKeyQuery", {
    type: "apiKey",
    in: "query",
    name: "key",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "ApiKeyBearer", {
    type: "http",
    scheme: "bearer",
  });
  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    security: [{ ApiKeyQuery: [] }, { ApiKeyBearer: [] }, {}],
    info: {
      title: "Queria Places",
      version: API_VERSION,
      description: [
        "日本の地名 (都道府県・市区町村・町字)・駅・施設を引くAPI。合併などで無くなった旧市町村は検索に出さず、/v1/places/{place_id} でだけ引ける。",
        [
          "- `GET /v1/autocomplete`: 入力の途中から候補を返す",
          "- `GET /v1/search`: 文字で場所を検索し、近い順に寄せて返す",
          "- `GET /v1/nearby`: 座標の周りの場所を近い順に返す",
          "- `GET /v1/places/{place_id}`: ID から詳細を返す",
          `- \`POST /v1/places/batch\`: ID から詳細を ${BATCH_MAX} 件までまとめて返す`,
        ].join("\n"),
        "API キーを `key` のクエリか `Authorization: Bearer` で渡す。キーは [queria.io](https://queria.io/settings/developer-keys) でログインして発行する。ブラウザから呼ぶときは、呼び出し元の Origin をキーに登録する。",
        `呼び出しの回数の上限は、${RATE_LIMIT}。無料のキーで結果を公開するときは \`source.attribution\` の出典も表示する。`,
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
  <title>Queria Places API</title>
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
      return fail(c, "method_not_allowed", `${allow} で呼んでください`);
    });
  }

  app.notFound((c) => fail(c, "not_found", "見つかりません"));
  return app;
};

export default makeApp(fromQueria);
