#!/usr/bin/env bash
set -euo pipefail
# 上流のデータセットは、ビルドを始めたときのバージョンのカタログを読む (profiles.yml)
pins="$("$(dirname "$0")/pin-upstream.sh")"
eval "$pins"
exec "$(dirname "$0")/../shared/scripts/build-fdl.sh" "$@"
