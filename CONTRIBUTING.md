# 開発への参加

不具合の報告と改善の提案は [Issues](https://github.com/queria-io/places/issues) で受け付けています。PR も歓迎します。

## API（`worker/`）

Node.js と pnpm を使います。

```bash
cd worker
pnpm install
pnpm test        # テスト。手元の小さな索引（test/index/out/）で動き、外に接続しない
pnpm typecheck
pnpm check       # oxlint と oxfmt
```

本物の索引で API を手元で動かすときは `pnpm dev` を実行します。`http://localhost:8787` で API が動きます。

```bash
pnpm dev
curl -G http://localhost:8787/v1/autocomplete --data-urlencode "q=しんじゅく"
```

手元の設定は `worker/cloudflare.config.ts` の `development` です。手元に索引を作らずに済むよう、stg の R2 バケット（`places-index-stg`）を読みます。Queria の Cloudflare アカウントを使えないときは、[セルフホスト](README.md#セルフホスト)の手順で自分のバケットに索引を作り、`R2_INDEX_BUCKET=<バケット名> pnpm dev` を実行します。

### デプロイ

Cloudflare の Workers Builds が、`main` に入った変更を `pnpm run deploy:stg`（`cf deploy --mode stg`）で stg（`queria-places-stg`）にデプロイします。PR をマージすると stg に出ます。`production` ブランチに入った変更は `pnpm run deploy`（`cf deploy`）で本番（`queria-places`）にデプロイします。ほかのブランチへの push ではデプロイしません。どちらもルートは `worker/` で、ビルドのコマンドはありません。

Apply（`.github/workflows/sync.yml`）がデータセットを作り直すと、Index（`.github/workflows/index.yml`）が続けて索引を作り、stg（`places-index-stg`）と本番（`places-index`）の R2 バケットに置きます。切り替える前に `worker/sdb.check.ts` の検索を試し、期待した答えが出なければ、使用中の索引を残して止まります。Worker は 1 分ごとに使用中の索引を確かめるので、索引が新しくなってもデプロイは要りません。

`worker/sdb.tables.ts` の宣言を変えると、`src/sdb.generated.ts` の `pin` が変わり、デプロイ済みの Worker は新しい宣言の索引を読みません。PR のブランチで Index を手動で実行し、stg に索引を置いてからマージします。本番の索引は main の Index が置くので、その実行が終わってから `main` を `production` に出します。

索引の表や検索の宣言（`worker/sdb.tables.ts`）を変えるときは、`pnpm index:test --update` を実行し、書き換わった `worker/src/sdb.generated.ts` と `worker/test/index/out/` を同じ PR に入れます。Worker は、自分と同じ宣言で作った索引だけを読みます。新しい宣言の索引が無いまま Worker をデプロイすると API が 500 を返すので、マージする前に、PR のブランチで Index を手動で実行します。前の宣言の索引はバケットに残り、デプロイ済みの Worker はそれを読み続けます。

## データセット（直下）

索引は dbt で作ります（`models/`）。Python の部品のテストは `uv sync && uv run pytest` で実行します。`worker/test/fixture/` の小さな表は `uv run python worker/test/make-fixture.py` で作り直し、続けて `worker/` で `pnpm index:test` を実行します。

次のものは、片方だけ変えないでください。

- 正規化の規則: `places/fold.py` と `worker/src/fold.ts`。`cases/fold.json` に例を足して両方でテストします
- 表の列と、`worker/sdb.tables.ts`・`worker/src/` の読み方
- 場所の ID（`models/search/mart/places.sql` の place_id）は利用者の手元に保存されます。作り方を変えないでください

## PR

- コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) で書きます
- [DESIGN.md](DESIGN.md) の観点への影響を PR に書きます
