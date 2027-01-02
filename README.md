# Queria Places

日本の地名（都道府県・市区町村・町字）、駅、施設を、入力の途中から検索する API です。合併などで無くなった旧市町村は検索の候補に出さず、`/v1/places/{id}` でだけ取得できます。地図の検索欄の候補と、座標の周りの場所（最寄りの駅・避難場所など）を返します。

このリポジトリは、Queria が運用する API（places.queria.io）のソースです。自分の Cloudflare アカウントで同じ API を動かすこともできます（[セルフホスト](#セルフホスト)）。

- API の説明: https://places.queria.io/docs
- API 仕様（OpenAPI）: https://places.queria.io/openapi.json
- 設計方針: [DESIGN.md](DESIGN.md)

```bash
curl -s -G https://places.queria.io/v1/autocomplete --data-urlencode "q=しんじゅく" \
  -H "Authorization: Bearer $QUERIA_API_KEY"
curl -s -H "Authorization: Bearer $QUERIA_API_KEY" "https://places.queria.io/v1/nearby?latitude=35.6812&longitude=139.7671&radius=1000&type=train_station"
```

| パス | 内容 |
| --- | --- |
| `GET /v1/autocomplete` | 入力の途中から候補を返す。ひらがなの読み、表記の揺れ（ヶとケ、全角と半角、長音）、名前の 2 語目以降（「附属病院」「新宿南口」）、チェーンの名前と略称（「スタバ」「マック」）からも検索する。都道府県・市区町村・町字は返すが、丁目・番地までの住所は返さない。`latitude`・`longitude` を渡すと近い候補を先に並べる |
| `GET /v1/search` | `/v1/autocomplete` と同じ索引で検索する。`latitude`・`longitude` を渡すと近さを重視して並べる（「病院」「公園」を地図の中心の近くから）。`industry` で日本標準産業分類（2〜4 桁）を絞るときは `latitude`・`longitude` が要り、中心から 1,000m の場所のうち名前か所在地に語を含むものを返す。`bbox` を渡すとその範囲の中から引く |
| `GET /v1/nearby` | 座標の周りの場所を近い順に返す。各場所の `distance` は検索の中心（`bbox` の場合は範囲の中央）からの距離をメートル単位の整数で表す。`latitude`・`longitude`・`radius` の代わりに `bbox`（西,南,東,北）で地図の表示範囲を渡せる。`type` で種類を、`industry` で日本標準産業分類（2〜4 桁）を絞り、`exclude_type` で種類を除く。続きは応答の `next_cursor` を `cursor` に渡して取得する |
| `GET /v1/types` | 場所の種類（`type`）の一覧と表示名を返す。一覧は [`reference/types.json`](reference/types.json) |
| `GET /v1/places/lookup` | Wikidata や Overture など、ほかのデータの ID から場所を引く |
| `GET /v1/places/{place_id}` | ID から場所の詳細を返す。追加の項目は `include` で指定する |
| `POST /v1/places/batch` | ID から詳細を 100 件までまとめて返す |

`/v1/autocomplete`・`/v1/search`・`/v1/nearby` は場所の一覧を `results` 配列で返します。件数は `limit` で指定します（既定 10 件、上限 20 件）。

検索結果と場所の詳細（batch を含む）の名前は、クエリの `language` で指定した言語で返します。指定できる言語タグ（BCP 47）は `ja`、`en`、`zh-Hans`、`zh-Hant`、`ko` です。省略した場合や指定した言語の名前がない場合は日本語で返します。`Accept-Language` ヘッダーは参照しません。

`/v1/autocomplete`・`/v1/search`・`/v1/nearby` の `type`（この種類だけ）と `exclude_type`（この種類を除く）は、`type=cafe&type=restaurant` のように繰り返して複数の種類を渡せます。人のいない設備（自動販売機・ATM・駐車場・宅配ロッカー・証明写真機など、`/v1/types` の `unattended` が true の種類）は、`type` で名指ししたときだけ返します（`type=atm`）。食品営業許可の台帳がある市区町村で台帳に載っていない、地図データだけの飲食店（閉店や重複が多い）は、`include_unlisted=true` を渡したときだけ返します。

`GET /v1/autocomplete` には任意の `session` を渡せます。同じ session の autocomplete の呼び出しは、まとめて 1 件と数えます。入力欄に入力を始めるたびに新しい値を作ってください（UUID を推奨）。1 つの session は 50 回の呼び出しか、最初の呼び出しから 180 秒で終わります。その後に同じ値で呼ぶと、新しい 1 件として数えます。値には半角英数字・`_`・`-` の 8〜64 文字を使えます。

住所の途中入力（丁目・番地まで）は [Queria Geocoder](https://github.com/queria-io/geocoder) の `/v1/autocomplete` が扱います。住所も出す検索欄は、2 つの `/v1/autocomplete` を並べて呼び、場所の候補を先に出して、住所の候補は届いたら後ろに足します。

## 場所の詳細

`GET /v1/places/{place_id}` と `POST /v1/places/batch` は、既定で `place` に次の項目を返します。

- 場所の ID、名前、読み、住所、座標（`place_id`、`name`、`reading`、`address`、`latitude`、`longitude`）
- 種類と地方公共団体コード（`type`、`type_label`、`kind`、`local_government_code`）
- 国と出典（`country`、`source_type`、`source_id`）

追加する項目の組は、URL のクエリに `?include=contact,industry` のようにカンマ区切りで指定します。指定した組の項目は、値がなければ `null` になります。指定していない組の項目は返しません。未知の組が含まれると 400（`invalid_request`）を返します。

| 組 | 追加する項目 |
| --- | --- |
| `contact` | `phone`、`websites`、`opening_hours` |
| `identifiers` | `identifiers`（同じ場所の、ほかのデータでの ID の一覧） |
| `industry` | `brand`、`industry_code`、`industry_detail_code`、`industry_detail_name` |
| `lines` | `lines`（駅の路線） |
| `photos` | `photos`（写真がない場合は `null`） |
| `wikidata` | `wikidata_id` |

たとえば、駅の路線を取得するには `GET /v1/places/9e393e15-cdb7-576e-8f7a-667184a7e349?include=lines` を呼びます。`POST /v1/places/batch?include=lines` では、本文の `place_ids` に指定したすべての場所に同じ組を適用します。

`POST /v1/places/batch` は、`place_ids` の順に単件取得と同じ応答を `results` 配列に並べます。各要素には `place` と `source` が入り、該当する場所がない場合は `error` が入ります。応答全体の `source` には取得できた場所の出典をまとめます。

## ほかのデータの ID から引く

`GET /v1/places/lookup?id_type=wikidata&id_value=Q179645&include=identifiers` のように ID の種類と ID を渡すと、同じ場所を `results` 配列で返します。`include=identifiers` を付けると、その場所のほかの ID も `identifiers` に入ります。1 つの ID が 2 つ以上の場所に付くことがあります。該当する場所がなければ、`results` は空の配列です。

| `id_type` | ID | 付く場所 |
| --- | --- | --- |
| `gers` | Overture Maps の GERS ID | 店・施設 |
| `fsq_place_id` | Foursquare の場所の ID | 店・施設 |
| `alltheplaces` | AllThePlaces の ID | 公式の店舗一覧にある店 |
| `wikidata` | Wikidata の項目（`Q179645`） | 都道府県・市区町村・駅・施設 |
| `osm_relation` | OpenStreetMap のリレーションの番号 | 都道府県・市区町村 |
| `geonameid` | GeoNames の番号 | 都道府県・市区町村 |
| `iso_3166_2` | ISO 3166-2 のコード（`JP-13`） | 都道府県 |
| `jp.local_government_code` | 全国地方公共団体コード（6 桁） | 都道府県・市区町村 |
| `jp.station_group_code` | 国土数値情報の駅のグループコード | 駅 |
| `jp.school_code` | 文部科学省の学校コード | 学校 |

全部の対応は、Queria のデータセット `places` の表 `search.place_identifiers` にあります。大量の ID をまとめて変換するときは、この表を使ってください。

## 利用条件

- API キーは `Authorization: Bearer` で渡します。キーは [queria.io](https://queria.io/settings/developer-keys) でログインして発行します。ブラウザから呼ぶときは、呼び出し元の Origin をキーに登録します。ブラウザ用のキーは `key` のクエリでも渡せます
- 呼び出しの回数の上限は、無料のキーが 1 分に 300 回・1 日 5 万回、Pro のキーが 1 分に 3,000 回です。上限を超えると 429 を返します
- 未定義のクエリパラメータや JSON キーを渡すと 400（`invalid_request`）を返します
- キーがない場合や無効な場合は 401、止めたキーと登録していない Origin からの呼び出しは 403 を返します
- 無料のキーで結果を公開するときは、レスポンスの `source.attribution` に入っている出典も表示してください

## 場所の ID

`place_id` は保存して後から `/v1/places/{place_id}` で引けます。

- ID は UUID です。Overture の施設は Overture の GERS ID をそのまま使います
- ほかの場所は、国・出典の種類・出典のコードをつないだ文字列から UUID v5 で作ります（`jp-pref-13`、`jp-city-131041`、`jp-town-131041-0024`、`jp-station-<駅のグループコード>`、`jp-school-<学校コード>`、`jp-evacuation-<共通 ID>`、`jp-medical_net-<医療情報ネットの ID>`、`jp-care-<介護保険事業所番号>`、`jp-disability-<障害福祉サービス等事業所番号>`、`jp-former-<歴史的行政区域の ID>`）。名前空間は `2793c141-cbcf-5565-9130-086d989b3960` です
- コードの無い公共施設、医療情報ネットに載っていない医療機関（国土数値情報）、介護・障害福祉サービスの事業所の一覧に載らない福祉施設（保育所・児童館など）は、市区町村コードと、名前と一覧の住所のハッシュを出典のコードにします。バス停・湖沼は、種類・市区町村コード・名前から作り、同じ市区町村の同じ名前（上りと下りのバス停など）は 1 件にまとめます
- 出典の種類とコードは、`/v1/places/{place_id}` の `source_type`・`source_id` で返します
- UUID にする前の ID（`station-003766`、`poi-<Overture の ID>` など）も `/v1/places/{place_id}` と `/v1/places/batch` で引けます。レスポンスの `place_id` は UUID の ID です
- データを作り直しても、同じ場所は同じ ID になります。出典のコードが変わる（名前の変更、合併、駅コードの振り直しなど）と ID も変わります
- 店や施設の ID が変わったときは、古い ID を渡しても今の場所を返します。レスポンスの `place_id` は今の ID なので、渡した ID と違えば保存した ID を置き換えてください
- 今の場所が 1 つに決まらない古い ID、閉店した店の ID、名前から作るバス停・湖沼の古い ID は 404 になります。ID と一緒に名前と座標も保存してください

## API の互換性

API のバージョンは仕様書の `info.version` に出しています（今は `0.1.0`）。1.0.0 より前は互換性を約束しません。互換性の決まりは [Queria Geocoder](https://github.com/queria-io/geocoder#api-の互換性) と同じです。候補とその順は、データの毎月の更新と並べ方の改善で変わります。結果に使ったデータのバージョンは `source.version` に出します。

## セルフホスト

自分の Cloudflare アカウントの Worker として、同じ API を動かせます。公開中の places データセットを手元にコピーし、そこから索引を作って自分の R2 バケットに置きます。API は R2 の索引だけを読みます。Node.js・pnpm・[uv](https://docs.astral.sh/uv/) を使います。

```bash
cd worker
pnpm install
pnpm exec cf auth login
pnpm exec cf r2 buckets create --name places-index
```

R2 の [API トークン](https://developers.cloudflare.com/r2/api/tokens/)（S3 互換）を作り、環境変数に入れます。

```bash
export CLOUDFLARE_ACCOUNT_ID=<アカウント ID>
export R2_ACCESS_KEY_ID=…
export R2_SECRET_ACCESS_KEY=…
export R2_INDEX_BUCKET=places-index
```

データセットをコピーして索引を作り、デプロイします。

```bash
# 先に「FDL のミラーを更新するとき」の手順で FDL CLI をインストールする
pnpm mirror
pnpm index
pnpm self-host
```

`https://places.<アカウントのサブドメイン>.workers.dev` で API が動きます。設定は [`worker/cloudflare.config.ts`](worker/cloudflare.config.ts) の `self-host` にあります。

- `pnpm mirror` は、`https://data.queria.io/datasets/queria/places/` の今のバージョンを `worker/mirror/` にコピーします。data.queria.io への要求は 1 分に 240 回までに間引くので、トークンなしの上限（IP アドレスごとに 1 分 300 回）の中でコピーできます
- `pnpm index` は [Static Database Builder](https://github.com/queria-io/static-db-builder) で索引を作り、R2 に置きます。空きディスクは 25GB を見込んでください。4 コアのマシンで 15 分ほどかかり、約 6.8 万のファイル（2.7GB）になります
- バケット名を変えるときは、`R2_INDEX_BUCKET` と `worker/cloudflare.config.ts` の `self-host` の R2 バケット名を合わせます
- データセットは毎月更新されます。最新のデータにするときは `pnpm mirror` と `pnpm index` をもう一度実行します。Worker をデプロイし直さなくても、1 分ほどで新しい索引に切り替わります。`pnpm index:prune` で、新しい 3 つを残して古い索引をバケットから消せます
- データの更新は自分で行います。その代わり、API の呼び出しに Queria への依存も料金もありません
- API キーの照合と回数の上限は付けていません。外に公開するときは、Cloudflare の WAF のレート制限などで上限をかけます

## 構成

- [benchmarks/](benchmarks/README.md) で駅名・学校名・医療機関名の部分一致検索を計測します。API が使う索引とは別に、比較用の索引を作ります。
- 直下: 索引の元になる dbt のデータセット（Queria の `places`）。Queria の公開データセットを読み、毎月 `.github/workflows/sync.yml` が作り直します
- `worker/`: Cloudflare Workers の API と、API が読む索引の設定（`sdb.config.ts`・`sdb.tables.ts`）。`.github/workflows/index.yml` が、公開中のデータセットから索引を作って R2 に置きます。API は R2 の索引を読みます

```bash
# データセット
uv sync
uv run pytest
scripts/build.sh            # dbt で作って fdl commit

# API
cd worker
pnpm install
pnpm test
pnpm typecheck
pnpm check
```

`worker/test/fixture/` の小さな表は `uv run python worker/test/make-fixture.py` で作り直します。テストが読む索引（`worker/test/index/`）は、この表から `pnpm index:test` で作り直します。

開発への参加の手順（テストの実行、手元で API を動かす方法）は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## デプロイ

Cloudflare の Workers Builds が、`production` ブランチへの push で本番（`queria-places`、https://places.queria.io）に、`main` への push で stg（`queria-places-stg`、https://places.stg.queria.io）にデプロイします。main に入った変更は、main → production の PR を「Create a merge commit」でマージすると本番に出ます。

stg では、stg の Queria で発行した API キーが要ります。キーは stg の Queria で照合します。索引は R2 のバケットから読みます（stg は `places-index-stg`、本番は `places-index`）。手でデプロイするときは `worker/` で `pnpm run deploy`（本番）か `pnpm run deploy:stg`（stg）を実行します。

## ライセンス

ライセンスは [FSL-1.1-MIT](LICENSE.md) です。自分や自社のために使う・動かす・直すのは自由で、同じものを他社向けのサービスとして提供することだけを禁じます。各バージョンは公開から 2 年たつと MIT License になります。データの利用条件は各出典に従います。

## FDL のミラーを更新するとき

`fdl mirror` を含む FDL CLI と DuckDB の Iceberg 拡張を使います。以下のコマンドで CLI をインストールし、`fdl` を PATH に通してください。

```bash
uv tool install 'fdl-cli==0.54.0'
```

`pnpm mirror` で公開中のバージョンのファイルと削除情報を取得します。初回は空の保存先を使い、以降は同じフォルダに差分を取得してください。別のツールで取得した既存のフォルダは先に退避してください。ローカルの Iceberg メタデータは絶対パスを含みます。保存先を移動したら、もう一度ミラーを更新してから索引を作成してください。

SDB 0.27.0 の索引作成時には、手元の Iceberg を DuckDB で開き、削除行を除外して読み取ります。Iceberg 拡張の初回インストールにはネットワーク接続が必要です。
