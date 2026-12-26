# CLAUDE.md

Queria Places。地名・駅・施設を入力の途中と座標から引く API。データとロジックを 1 つのリポジトリに置き、同じ PR で一緒に直す。設計は [DESIGN.md](DESIGN.md) が正。

- 直下: 索引の元になる dbt のデータセット（Queria の `places`）。毎月 `.github/workflows/sync.yml` が作り直す
- `worker/`: Cloudflare Workers の API と、API が読む索引の設定（`sdb.config.ts`・`sdb.tables.ts`）。`.github/workflows/index.yml` が索引を作って R2 に置き、Worker は R2 から読む

守ること:

- 正規化は `places/fold.py` と `worker/src/fold.ts` を同じ規則に保つ。`cases/fold.json` に例を足して両方で試験する
- 表の列と `worker/sdb.tables.ts`・`worker/src/` の読み方は、片方だけ変えない。`KEY_LENGTH`（`place_keys.py` と `search.ts`）、cell の式（`sdb.tables.ts` と `nearby.ts`）も同じ
- `worker/sdb.tables.ts` を変えたら、`pnpm index:test --update` で `src/sdb.generated.ts` とテストの索引を作り直す。マージする前に、PR のブランチで Index を手動で実行する
- 表は毎回まるごと作り直す（incremental にしない）。前のビルドを読むのは `place_id_successors`（無くなった場所の ID と今の ID の組、`places/successors.py`）だけ
- 場所の ID（`places.sql` の place_id）は外に保存される。作り方を変えない。変えるときは旧 ID を引けるようにする
- 改修では DESIGN.md の観点で影響を確認し、PR に書く
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync && uv run pytest
scripts/build.sh                                # dbt で作って fdl commit
uv run python worker/test/make-fixture.py       # テストの表を作り直す（続けて worker/ で pnpm index:test）
cd worker && pnpm test && pnpm typecheck && pnpm check
```
