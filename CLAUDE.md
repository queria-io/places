# CLAUDE.md

Queria Places Search。地名・駅・施設を入力の途中と座標から引く API。データとロジックを 1 つのリポジトリに置き、同じ PR で一緒に直す。設計は [DESIGN.md](DESIGN.md) が正。

- 直下: Worker が読む索引を作る dbt のデータセット（Queria の `places_search`）。毎月 `.github/workflows/sync.yml` が作り直す
- `worker/`: Cloudflare Workers の API。FDL の `refs/heads/main` が指すバージョンの Parquet を data.queria.io から Range で読む

守ること:

- 正規化は `places_search/fold.py` と `worker/src/fold.ts` を同じ規則に保つ。`cases/fold.json` に例を足して両方で試験する
- 表の列・並び・行グループ（`dbt_project.yml` の pre_hook と各モデルの ORDER BY）と `worker/src/` の読み方は、片方だけ変えない。`KEY_LENGTH`（`place_key.py` と `search.ts`）、cell の式（`place_near.sql` と `nearby.ts`）も同じ
- 表は毎回まるごと作り直す（incremental にしない）
- 場所の ID（`place.sql` の place_id）は外に保存される。作り方を変えない。変えるときは旧 ID を引けるようにする
- 改修では DESIGN.md の観点で影響を確認し、PR に書く
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync && uv run pytest
scripts/build.sh                                # dbt で作って fdl commit
uv run python worker/test/make-fixture.py       # テストの索引を作り直す
cd worker && pnpm test && pnpm typecheck && pnpm check
```
