#!/usr/bin/env bash
# profiles.yml が読む上流のデータセットごとに、最新の公開バージョンのメタデータの URL を
# UPSTREAM_<エイリアス> として export する文を出す。ビルドの前に eval "$(scripts/pin-upstream.sh)" で使う
set -euo pipefail

for name in address_br nlftp e_stat poi codh places area_profile; do
    url="$(uv run --frozen python -c 'import sys; from shared.scripts.project_catalog import catalogs; print(next(catalogs(sys.argv[1]))[0])' "$name")"
    echo "export UPSTREAM_$(echo "$name" | tr '[:lower:]' '[:upper:]')=$url"
done
