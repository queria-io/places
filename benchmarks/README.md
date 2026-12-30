# 部分一致検索の読み取り量を比較する

国土交通省の[国土数値情報](https://nlftp.mlit.go.jp/ksj/)から鉄道（N02-24）、学校（P29-21）、医療機関（P04-20）の名称を抽出します。各ファイルの元の順序で空の名称を除き、等間隔に1万件を選びます。同名の行も残します。取得時に配布ファイルの SHA-256 を照合します。

SDB posting rows ワークフローはベンチマークの変更時と毎週月曜の日本時間3時23分に実行します。定期実行の対象はワークフローで固定した SDB のコミットです。リリース候補の確認には手動実行で revision に対象のコミットを指定します。結果は posting-rows 成果物の revision.txt と report.json に保存します。

## 手元で実行する

Node.js 24 で [SDB](https://github.com/udus122/static-db-builder) の対象コミット（初回の比較は `dced76839a805dd39b9f7e892ef7d0e28c620cb8`）を隣のディレクトリに用意し、このリポジトリのルートから実行します。

```sh
(cd ../static-db-builder && npm ci --ignore-scripts && npm run build)
export NLFTP_DATA="$(mktemp -d)/nlftp"
bash benchmarks/download.sh
node ../static-db-builder/benchmarks/posting-rows.mjs benchmarks/posting-rows.mjs "$NLFTP_DATA/report.json"
```

取得済みの同じ GeoJSON を使う場合は NLFTP_DATA にrailway、school、medical の3つを含むディレクトリを指定し、取得を省略できます。毎回、新しい出力ファイル名を指定してください。

## 比較方法

各データセットに固定した10語を1回ずつ検索します。IDと名称の索引を使い、20件ずつ最後まで読み、全件走査とIDと順序が一致するか確認します。実際の利用頻度や本番APIの通信時間は測っていません。

- firstBytes は各検索のクライアント初期化から先頭ページまで、fullBytes は初期化から最終ページまでの読み取り量の合計です。HTTPヘッダーは含みません。
- ratios の vsOmitted は自動設定の読み取り量を分割なしで割った値、vsBest は固定値7通りの最小値で割った値です。初回と全ページを別々に比較します。
- 同じ検索語と入力の sha256 で files、indexBytes、manifestBytes、buildMs も確認します。ビルド時間は各設定1回の参考値です。
