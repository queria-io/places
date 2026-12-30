#!/usr/bin/env bash
set -euo pipefail

: "${NLFTP_DATA:?Set NLFTP_DATA to a new directory}"
mkdir "$NLFTP_DATA"
cd "$NLFTP_DATA"
mkdir railway school medical

fetch() {
  local id="$1" member="$2" output="$3" checksum="$4"
  curl --retry 3 -fsSL "https://nlftp.mlit.go.jp/ksj/gml/data/${id%-*}/$id/${id}_GML.zip" -o "$id.zip"
  printf '%s  %s.zip\n' "$checksum" "$id" | shasum -a 256 -c -
  unzip -p "$id.zip" "$member" > "$output.geojson"
  rm "$id.zip"
}

fetch N02-24 UTF-8/N02-24_Station.geojson railway/N02-24_Station 504eefd4411cd0fd3ad9a50f35da2f5da07949d5144ded7630df0972f8deaac7
fetch P29-21 P29-21.geojson school/P29-21 1e161d40ec3319e6840628a3de524a84098c3be38157d54f82fcaa4ef0c37591
fetch P04-20 P04-20_GML/P04-20.geojson medical/P04-20 24d49390c0760416223784ab2dbb6ad852dbda9a07a5d3b769fba91be91c9732
