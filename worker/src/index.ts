// 場所検索 API。地名 (都道府県・市区町村・町字)・駅・施設を、入力の途中から引く (README.md)。旧市町村は /v1/places でだけ引ける。
// 応答は Queria の API で共通の形 (snake_case・source・{"error":{"code","message"}})
import { createRoute, z } from "@hono/zod-openapi";
import {
  type ApiBindings,
  apiApp,
  ErrorSchema,
  reject,
  SessionSchema,
  SourceSchema as Source,
  waitUntilOf,
} from "./api/app";
import { decodeCursor, encodeCursor } from "./api/cursor";
import { ApiError, errorResponse, Unavailable } from "./api/errors";

import {
  DETAIL_GROUPS,
  LANGUAGES,
  notFoundItem,
  detail,
  type DetailGroup,
  ID_TYPES,
  type Identifiers,
  placeResponse,
  type PlaceRow,
  sourceOf,
  suggestion,
} from "./answer";
import { type Bbox, bboxCircle, MAX_RADIUS, MAX_RADIUS_WITH_POI, nearby, withPoi } from "./nearby";
import { currentPlaceId } from "./place-id";
import { autocomplete, containsAll, KINDS, searchMode, splits, tooBroad } from "./search";
import { type Index, indexOpener } from "./source";
import { PLACE_TYPES } from "./types";

export type Env = ApiBindings & {
  /** 索引を置いた R2 バケット (sdb.config.ts) */
  INDEX: R2Bucket;
};

const API_VERSION = "0.1.0";
const MAX_INPUT_LENGTH = 100;
const MAX_LIMIT = 20;
const BATCH_MAX = 100;
/** ページ送りで飛ばせる件数の上限 */
const MAX_OFFSET = 10_000;

/** cursor の中身。nearby の何件目から返すか */
const isOffset = (v: unknown): v is { offset: number } =>
  typeof v === "object" &&
  v !== null &&
  "offset" in v &&
  Number.isSafeInteger(v.offset) &&
  (v.offset as number) >= 0 &&
  (v.offset as number) <= MAX_OFFSET;
const RATE_LIMIT = "無料のキーは 1 分に 300 回・1 日 5 万回、Pro のキーは 1 分に 3,000 回まで";

/** 索引を開く。テストでは手元の索引を渡す。waitUntil にはリクエストのあとも続ける処理を渡す */
export type Load = (env: Env, waitUntil?: (p: Promise<unknown>) => void) => Promise<Index>;

const openIndex = indexOpener();
const fromBucket: Load = ({ INDEX }, waitUntil) =>
  openIndex({ from: INDEX, cache: caches.default, waitUntil });

const methodNotAllowed = (allow: string) => () =>
  errorResponse(new ApiError("method_not_allowed", `Use ${allow}`, 405, { Allow: allow }));

export const makeApp = (load: Load) => {
  const indexOf: Load = async (env, waitUntil) => {
    try {
      return await load(env, waitUntil);
    } catch (e) {
      throw new Unavailable("cannot read the index", { cause: e });
    }
  };
  // エラーの形・CORS・API キーの照合 (/v1/*) は src/api/app.ts
  const app = apiApp<{ Bindings: Env }>("places", undefined, {
    sessionPaths: ["/v1/autocomplete"],
  });

  const Kind = z.enum(KINDS).openapi({ description: "場所の区分" });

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
      latitude: z.number(),
      longitude: z.number(),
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
    local_government_code: z
      .string()
      .nullable()
      .openapi({ description: "所在する市区町村の地方公共団体コード (6 桁、検査数字つき)" }),
    lines: z.array(z.string()).nullable().optional().openapi({ description: "駅の路線" }),
    phone: z.string().nullable().optional().openapi({
      description:
        "電話番号。営業許可の台帳にあればそれ、無ければ Overture の 1 件目。店と施設のほかは null",
    }),
    websites: z
      .array(z.string())
      .nullable()
      .optional()
      .openapi({ description: "Web サイトの URL (Overture)" }),
    brand: z.string().nullable().optional().openapi({
      description: "ブランド名。各社の公式の店舗一覧 (AllThePlaces) と対応の付いた店だけ",
      example: "スターバックス",
    }),
    industry_code: z.string().nullable().optional().openapi({
      description: "日本標準産業分類の中分類 (2 桁)",
      example: "76",
    }),
    industry_detail_code: z.string().nullable().optional().openapi({
      description:
        "日本標準産業分類 (平成 25 年改定) の細分類 (4 桁)。経済センサス‐活動調査 (令和 3 年) と同じ改定",
      example: "7671",
    }),
    industry_detail_name: z.string().nullable().optional().openapi({
      description: "細分類の名称",
      example: "喫茶店",
    }),
    opening_hours: z.string().nullable().optional().openapi({
      description:
        "営業時間。各社の公式の店舗一覧 (AllThePlaces) と対応の付いた店だけ。OpenStreetMap の opening_hours の書式",
      example: "Mo-Su 07:00-22:00",
    }),
    identifiers: z
      .array(
        z.object({
          id_type: z
            .string()
            .openapi({ description: "ID の種類。/v1/places/lookup の id_type と同じ" }),
          id_value: z.string().openapi({ description: "ID" }),
        }),
      )
      .nullable()
      .optional()
      .openapi({
        description:
          "同じ場所の、ほかのデータでの ID。同じ種類の ID が 2 つ以上のこともある。無いときは null",
        example: [{ id_type: "wikidata", id_value: "Q179645" }],
      }),
    wikidata_id: z.string().nullable().optional().openapi({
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
      .nullable()
      .optional()
      .openapi({
        description:
          "写真。Wikidata の項目の画像 (Wikimedia Commons)。表示するときは author・license・source_url を画像の近くに出す (多くのライセンスの条件)。人が写っている印のある画像は返さない。写真の無い場所は null",
      }),
  }).openapi("Place");

  const errors = (codes: (400 | 404 | 429 | 500)[]) =>
    Object.fromEntries(
      [...codes, ...([401, 403] as const)].map((code) => [
        code,
        {
          content: { "application/json": { schema: ErrorSchema } },
          description: {
            400: "パラメータが不正 (unknown parameters を含む)",
            401: "API キーがないか、正しくない (invalid_key)。有効期限が切れている (key_expired)",
            403: "キーが止められている (key_suspended)、キーに登録していない Origin から呼んだ (origin_not_allowed)、キーでこの API を許可していない (api_not_allowed)",
            404: "その ID の場所が無い",
            429: `リクエストの回数が上限 (${RATE_LIMIT}) を超えた (rate_limited)。アカウントの月間枠を使い切ったときは quota_exceeded。Retry-After に次に呼べるまでの秒数`,
            500: "索引を読めない (internal)",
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
        .refine(([w, s, e, n]) => w < e && s < n, "bbox needs west < east and south < north"),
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
      ? `bbox is too wide: keep the center to corner within ${max} m`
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
    .default("ja")
    .openapi({
      param: { name: "language", in: "query" },
      example: "en",
      description:
        "名前を返す言語 (BCP 47: ja・en・zh-Hans・zh-Hant・ko)。既定は ja。Accept-Language は参照しない。" +
        "ja のほかは Wikidata の名前で、その言語の名前が無い場所は日本語の名前を返す。入力はどの言語でも引ける",
    } as never);

  const PRIVATE = { "Cache-Control": "no-store" };
  const CACHED = { "Cache-Control": "public, max-age=300" };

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
      "地名・駅・施設を、入力の途中・ひらがなの読み・表記の揺れ (ヶとケ、全角と半角など) から引く。空白で区切った複数の語は、1 つの語で引き、ほかの語が名前か所在地に含まれる候補に絞る。latitude と longitude を渡すと、近い候補を先に並べる。都道府県・市区町村・町字は返すが、丁目・番地までの住所の途中 (「千代田区紀尾井町1」) は返さない。住所も出す検索欄は、Queria Geocoder の /v1/autocomplete を並べて呼び、届いた候補を後ろに足す",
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
        latitude: number("latitude", -90, 90),
        longitude: number("longitude", -180, 180),
        type: typeParam,
        exclude_type: excludeTypeParam,
        include_unlisted: includeUnlistedParam,
        limit: limitParam(10),
        language: languageParam,
        session: SessionSchema.openapi({
          param: {
            name: "session",
            in: "query",
            description:
              "同じ session の autocomplete の呼び出しは、まとめて 1 件と数えます。入力欄に入力を始めるたびに新しい値を作ってください（UUID を推奨）。1 つの session は 50 回の呼び出しか、最初の呼び出しから 180 秒で終わります。その後に同じ値で呼ぶと、新しい 1 件として数えます。",
          },
        }),
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({ results: z.array(Suggestion), source: Source })
              .openapi("AutocompleteResponse"),
          },
        },
        description: "候補を並べた順に返す",
      },
      ...errors([400, 429, 500]),
    },
  });

  app.openapi(autocompleteRoute, async (c) => {
    const {
      q,
      latitude: lat,
      longitude: lng,
      type,
      exclude_type: exclude,
      include_unlisted: includeUnlisted,
      limit,
      language,
    } = c.req.valid("query");
    if ((lat === undefined) !== (lng === undefined)) {
      return reject("invalid_request", "Pass both latitude and longitude");
    }
    const started = Date.now();
    const index = await indexOf(c.env, waitUntilOf(c));
    const setup = Date.now();
    const n = limit ?? 10;
    const found = await autocomplete(index, {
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
        results: found.map((p) => suggestion(p, language)),
        source: sourceOf(index.version, found),
      },
      200,
      PRIVATE,
    );
  });

  const searchRoute = createRoute({
    method: "get",
    path: "/v1/search",
    summary: "文字で場所を検索し、近い順に寄せて返す",
    description: `/v1/autocomplete と同じ索引 (名前・読み・名前の途中の語の頭から) で引く。住所の候補は足さない (autocomplete と同じ)。latitude と longitude を渡すと、近さを autocomplete より強く効かせて並べる (距離 10 倍ごとに 2 点)。industry を渡すと、中心から ${MAX_RADIUS_WITH_POI} m の中で名前か所在地に語を含み、その産業分類の付いた場所を近い順に返す (latitude と longitude か bbox が要る)。bbox を渡すと、その範囲の中で名前か所在地に語を含む場所を範囲の中央に近い順に返す。周りの場所から引くときは読みでは引かない`,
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
        latitude: number("latitude", -90, 90),
        longitude: number("longitude", -180, 180),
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
              .object({ results: z.array(Suggestion), source: Source })
              .openapi("SearchResponse"),
          },
        },
        description: "並べた順",
      },
      ...errors([400, 429, 500]),
    },
  });

  app.openapi(searchRoute, async (c) => {
    const {
      q,
      latitude: lat,
      longitude: lng,
      bbox,
      type,
      exclude_type: exclude,
      include_unlisted: includeUnlisted,
      industry,
      limit,
      language,
    } = c.req.valid("query");
    if ((lat === undefined) !== (lng === undefined)) {
      return reject("invalid_request", "Pass both latitude and longitude");
    }
    const near =
      lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : undefined;
    if (near !== undefined && bbox !== undefined) {
      return reject("invalid_request", "Pass latitude and longitude, or bbox, not both");
    }
    if (industry !== undefined && near === undefined && bbox === undefined) {
      return reject("invalid_request", "industry needs latitude and longitude, or bbox");
    }
    const wide = bbox && tooWide(bbox, type);
    if (wide) return reject("invalid_request", wide);
    const index = await indexOf(c.env, waitUntilOf(c));
    // 範囲か産業分類で絞るときは、周りの場所から名前か所在地に語を含むものを近い順に返す
    // (検索キーの索引は座標と産業分類を持たない)
    const area = bbox
      ? { ...bboxCircle(bbox), bbox }
      : industry !== undefined && near !== undefined
        ? { center: near, radius: MAX_RADIUS_WITH_POI }
        : undefined;
    if (area !== undefined) {
      const places = await nearby(index, {
        ...area,
        types: type,
        excludeTypes: exclude,
        includeUnlisted,
        industry,
        match: (p) => containsAll(p, q),
        limit: limit ?? 10,
      });
      return c.json(
        {
          results: places.map((p) => suggestion(p, language)),
          source: sourceOf(index.version, places),
        },
        200,
        PRIVATE,
      );
    }
    const mode = searchMode(near !== undefined);
    const words = await splits(index, q);
    // 「公園」のようによくある語は、中心があれば周りの場所から名前に含むものを近い順に返す
    // (前もって並べた上位の候補は中心を見ていないため)
    // 周りの場所は読みを持たないので、ひらがなの入力などで 1 件も当たらなければ索引から引き直す
    const around =
      near && tooBroad(words, mode)
        ? await nearby(index, {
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
            index,
            {
              input: q,
              near,
              types: type,
              excludeTypes: exclude,
              includeUnlisted,
              limit: limit ?? 10,
            },
            mode,
            words,
          );
    return c.json(
      {
        results: places.map((p) => suggestion(p, language)),
        source: sourceOf(index.version, places),
      },
      200,
      PRIVATE,
    );
  });

  const nearbyRoute = createRoute({
    method: "get",
    path: "/v1/nearby",
    summary: "座標の周りの場所を近い順に返す",
    description: `中心から半径 radius (m) の中の場所を近い順に返す。最寄りの駅は type=train_station、避難場所は type=evacuation_site のように種類で絞る。industry=7671 (喫茶店) のように日本標準産業分類でも絞れる。半径は ${MAX_RADIUS} m まで。公的な一覧に無い種類 (飲食店など) を含むとき (type を渡さないときも) は ${MAX_RADIUS_WITH_POI} m まで。latitude・longitude・radius の代わりに bbox を渡すと、地図の表示範囲の中の場所を範囲の中央に近い順に返す。続きは応答の next_cursor を cursor に渡して引く`,
    request: {
      query: z.object({
        latitude: number("latitude", -90, 90),
        longitude: number("longitude", -180, 180),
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
        cursor: z
          .string()
          .max(200)
          .optional()
          .openapi({
            param: { name: "cursor", in: "query" },
            description:
              "前の応答の next_cursor。ほかのパラメーターは前と同じにする。中身の形に頼らない",
          } as never),
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({
                results: z.array(
                  Suggestion.extend({
                    distance: z.number().int().openapi({
                      description:
                        "検索の中心 (bbox の場合は範囲の中央) からの距離。単位はメートル",
                    }),
                  }),
                ),
                next_cursor: z.string().nullable().openapi({
                  description: "続きがあれば、cursor に渡す値。無ければ null",
                }),
                source: Source,
              })
              .openapi("NearbyResponse"),
          },
        },
        description: "近い順",
      },
      ...errors([400, 429, 500]),
    },
  });

  app.openapi(nearbyRoute, async (c) => {
    const q = c.req.valid("query");
    const { latitude: lat, longitude: lng, bbox, type, industry, language } = q;
    if (bbox !== undefined && (lat !== undefined || lng !== undefined || q.radius !== undefined)) {
      return reject("invalid_request", "Pass latitude, longitude and radius, or bbox, not both");
    }
    const radius = q.radius ?? 500;
    const area =
      bbox !== undefined
        ? { ...bboxCircle(bbox), bbox }
        : lat !== undefined && lng !== undefined
          ? { center: { latitude: lat, longitude: lng }, radius }
          : undefined;
    if (area === undefined) {
      return reject("invalid_request", "Pass latitude and longitude, or bbox");
    }
    const wide = bbox && tooWide(bbox, type);
    if (wide) return reject("invalid_request", wide);
    if (bbox === undefined && withPoi(type) && radius > MAX_RADIUS_WITH_POI) {
      return reject(
        "invalid_request",
        `radius is at most ${MAX_RADIUS_WITH_POI} m when the types include places outside the public lists`,
      );
    }
    const index = await indexOf(c.env, waitUntilOf(c));
    const offset = q.cursor === undefined ? 0 : decodeCursor(q.cursor, isOffset).offset;
    const n = q.limit ?? 10;
    // 1 件多く読み、続きがあるかを見る
    const found = await nearby(index, {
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
        results: places.map((p) => ({ ...suggestion(p, language), distance: p.distance })),
        next_cursor:
          found.length > offset + n && offset + n <= MAX_OFFSET
            ? encodeCursor({ offset: offset + n })
            : null,
        source: sourceOf(index.version, places),
      },
      200,
      PRIVATE,
    );
  });

  /** 渡された ID から場所を引く。places に無い ID は、出典のコードが変わる前の ID として今の場所を引く */
  const readPlaces = async ({ db }: Index, ids: string[]): Promise<Map<string, PlaceRow>> => {
    const read = async (placeIds: string[]) =>
      new Map((await db.places.byId.many(placeIds)).map((p) => [p.place_id, p]));
    const found = await read(ids);
    const missing = ids.filter((id) => !found.has(id));
    if (!missing.length) return found;
    const moved = await db.place_id_successors.byPreviousId.many(missing);
    if (!moved.length) return found;
    const current = await read([...new Set(moved.map((m) => m.place_id))]);
    return new Map([
      ...found,
      ...moved.flatMap((m) => {
        const p = current.get(m.place_id);
        return p ? [[m.previous_place_id, p] as const] : [];
      }),
    ]);
  };

  /** include に identifiers があるときだけ、ほかのデータでの ID を引く */
  const readIdentifiers = async (
    { db }: Index,
    places: Iterable<PlaceRow>,
    include: readonly DetailGroup[],
  ): Promise<Identifiers> => {
    const ids = include.includes("identifiers")
      ? [...new Set([...places].map((p) => p.place_id))]
      : [];
    if (!ids.length) return new Map();
    return Map.groupBy(await db.place_identifiers.byPlaceId.many(ids), (i) => i.place_id);
  };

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
      ...errors([400, 429]),
    },
  });

  app.openapi(typesRoute, (c) =>
    c.json({ types: [...PLACE_TYPES] }, 200, { "Cache-Control": "public, max-age=3600" }),
  );

  const detailQuery = z.object({
    language: languageParam,
    include: z
      .string()
      .transform((value) => value.split(","))
      .pipe(z.array(z.enum(DETAIL_GROUPS)))
      .optional()
      .transform((value) => value ?? [])
      .openapi({
        param: {
          name: "include",
          in: "query",
          description: [
            "追加する項目の組をカンマ区切りで指定する。指定した組の値がない項目は null。未知の組は 400 invalid_request。",
            "- contact: phone, websites, opening_hours",
            "- identifiers: identifiers",
            "- industry: brand, industry_code, industry_detail_code, industry_detail_name",
            "- lines: lines",
            "- photos: photos",
            "- wikidata: wikidata_id",
          ].join("\n"),
        },
        type: "string",
        example: "contact,industry",
      }),
  });

  const PlaceResponse = z.object({ place: Place, source: Source }).openapi("PlaceResponse");

  const lookupRoute = createRoute({
    method: "get",
    path: "/v1/places/lookup",
    summary: "ほかのデータの ID から場所を引く",
    description:
      "Wikidata や Overture などの ID を渡すと、同じ場所の詳細を返す。1 つの ID が 2 つ以上の場所に付くことがあるので、results は配列で返す。該当する場所がなければ空の配列を返す。include=identifiers を付けると、その場所のほかの ID も返す",
    request: {
      query: detailQuery.extend({
        id_type: z.enum(ID_TYPES).openapi({
          param: { name: "id_type", in: "query" },
          description: [
            "渡す ID の種類",
            "- alltheplaces: AllThePlaces の ID",
            "- fsq_place_id: Foursquare の場所の ID",
            "- geonameid: GeoNames の番号",
            "- iso_3166_2: ISO 3166-2 のコード（都道府県。JP-13）",
            "- jp.local_government_code: 全国地方公共団体コード（6 桁）",
            "- jp.school_code: 文部科学省の学校コード",
            "- jp.station_group_code: 国土数値情報の駅のグループコード",
            "- osm_relation: OpenStreetMap のリレーションの番号（都道府県と市区町村）",
            "- gers: Overture Maps の GERS ID",
            "- wikidata: Wikidata の項目",
          ].join("\n"),
          example: "wikidata",
        }),
        id_value: z
          .string()
          .min(1)
          .max(200)
          .openapi({
            param: { name: "id_value", in: "query" },
            description: "渡す ID",
            example: "Q179645",
          }),
      }),
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({ results: z.array(Place), source: Source })
              .openapi("PlacesLookupResponse"),
          },
        },
        description: "ID の付いた場所",
      },
      ...errors([400, 429, 500]),
    },
  });

  // {place_id} より先に登録する
  app.openapi(lookupRoute, async (c) => {
    const { id_type, id_value, language, include } = c.req.valid("query");
    const index = await indexOf(c.env, waitUntilOf(c));
    const matched = await index.db.place_identifiers.byIdentifier.many([`${id_type} ${id_value}`]);
    const found = await readPlaces(index, [...new Set(matched.map((m) => m.place_id))]);
    const places = [...found.values()].sort((a, b) => b.importance - a.importance);
    const identifiers = await readIdentifiers(index, places, include);
    return c.json(
      {
        results: places.map((p) => detail(p, language, include, identifiers)),
        source: sourceOf(index.version, places),
      },
      200,
      PRIVATE,
    );
  });

  const placeRoute = createRoute({
    method: "get",
    path: "/v1/places/{place_id}",
    summary: "ID から場所の詳細を返す",
    request: {
      query: detailQuery,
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
            schema: PlaceResponse,
          },
        },
        description: "場所の詳細",
      },
      ...errors([400, 404, 429, 500]),
    },
  });

  // batch を場所の ID として引かない
  app.get("/v1/places/batch", methodNotAllowed("POST"));
  app.openapi(placeRoute, async (c) => {
    const id = await currentPlaceId(c.req.valid("param").place_id);
    const { language, include } = c.req.valid("query");
    const index = await indexOf(c.env, waitUntilOf(c));
    const p = (await readPlaces(index, [id])).get(id);
    if (!p) return reject("not_found", "No place has this ID");
    const identifiers = await readIdentifiers(index, [p], include);
    return c.json(placeResponse(p, language, index.version, include, identifiers), 200, CACHED);
  });

  const batchRoute = createRoute({
    method: "post",
    path: "/v1/places/batch",
    summary: "ID から場所の詳細をまとめて返す",
    description: `ID を 1 回に ${BATCH_MAX} 件まで JSON の place_ids で渡す。results には ID ごとの単件取得と同じ応答を入力順に並べる。各要素は place と source を含み、該当する場所がない場合は error を返す`,
    request: {
      query: detailQuery,
      body: {
        content: {
          "application/json": {
            schema: z
              .object({ place_ids: z.array(z.string().min(1).max(100)).min(1).max(BATCH_MAX) })
              .openapi("PlacesBatchRequest"),
          },
        },
        required: true,
      },
    },
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z
              .object({
                results: z.array(z.union([PlaceResponse, ErrorSchema])),
                source: Source,
              })
              .openapi("PlacesBatchResponse"),
          },
        },
        description: "渡した ID と同じ順・同じ数",
      },
      ...errors([400, 429, 500]),
    },
  });

  app.openapi(batchRoute, async (c) => {
    const ids = await Promise.all(c.req.valid("json").place_ids.map(currentPlaceId));
    const { language, include } = c.req.valid("query");
    const index = await indexOf(c.env, waitUntilOf(c));
    const found = await readPlaces(index, [...new Set(ids)]);
    const identifiers = await readIdentifiers(index, found.values(), include);
    return c.json(
      {
        results: ids.map((id) => {
          const p = found.get(id);
          return p
            ? placeResponse(p, language, index.version, include, identifiers)
            : notFoundItem();
        }),
        source: sourceOf(index.version, [...found.values()]),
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
    security: [{ ApiKeyQuery: [] }, { ApiKeyBearer: [] }],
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
        "API キーは `Authorization: Bearer` で渡す。キーは [queria.io](https://queria.io/settings/developer-keys) でログインして発行する。ブラウザから呼ぶキーは呼び出し元の Origin を登録し、そのキーだけは `key` のクエリでも渡せる。",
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
    ["/v1/types", "GET"],
    ["/v1/places/batch", "POST"],
    ["/v1/places/:place_id", "GET"],
  ] as const) {
    app.all(path, methodNotAllowed(allow));
  }

  return app;
};

export default makeApp(fromBucket);
