#!/usr/bin/env bash
# profiles.yml が読む上流のデータセットごとに、いま main が指すバージョンのメタデータの URL を
# UPSTREAM_<エイリアス> として export する文を出す。ビルドの前に eval "$(scripts/pin-upstream.sh)" で使う
set -euo pipefail

for name in address_br nlftp e_stat overturemaps poi gsi codh mhlw; do
    url="$(uv run fdl url "https://data.queria.io/datasets/queria/$name/")"
    echo "export UPSTREAM_$(echo "$name" | tr '[:lower:]' '[:upper:]')=$url"
done
