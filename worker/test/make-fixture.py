"""テスト用の小さな索引を test/fixture/ に作る。

usage (リポジトリの直下で): uv run python worker/test/make-fixture.py && (cd worker && pnpm index:test)

本番と同じ place_keys.py の keys_of でキーを作り、本番と同じく key_bucket ごとのファイルに key の順に並べて行グループ 4,096 行で書く。
読みは本番の Sudachi の代わりに下の表で与える。場所は架空の importance を持つ
"""
import importlib.util
import json
import shutil
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = Path(__file__).resolve().parent / "fixture"

spec = importlib.util.spec_from_file_location("place_key", ROOT / "models/search/mart/place_keys.py")
place_key = importlib.util.module_from_spec(spec)
spec.loader.exec_module(place_key)

import sys  # noqa: E402

sys.path.insert(0, str(ROOT))
from places.place_id import place_uuid  # noqa: E402
from places.same import same_places  # noqa: E402

# source_key (種類と元のコード。places.sql と同じ), kind, name, address, reading, longitude, latitude, primary_type, importance
PLACES = [
    ("pref-13", "prefecture", "東京都", None, "トウキョウト", 139.69, 35.69, "prefecture", 7.1),
    ("city-131041", "city", "新宿区", "東京都", "シンジュクク", 139.70, 35.69, "municipality", 5.5),
    ("city-132128", "city", "日野市", "東京都", "ヒノシ", 139.39, 35.67, "municipality", 5.3),
    ("city-253839", "city", "日野町", "滋賀県蒲生郡", "ヒノチョウ", 136.25, 35.01, "municipality", 4.3),
    # 合併で無くなった旧市町村。検索のキーを持たず、/v1/places でだけ引ける
    ("former-08B0001", "former_city", "筑波町", "茨城県筑波郡", "ツクバマチ", 140.10, 36.22, "former_municipality", 3.0),
    ("town-131041-0023", "town", "西新宿", "東京都新宿区", "ニシシンジュク", 139.69, 35.69, "machiaza", 4.3),
    ("town-131041-0024", "town", "新宿", "東京都新宿区", "シンジュク", 139.71, 35.69, "machiaza", 4.2),
    ("town-122017-0100", "town", "大字三沢", "千葉県", "ミサワ", 140.1, 35.6, "machiaza", 2.0),
    ("station-003766", "station", "新宿駅", "東京都新宿区", None, 139.70, 35.69, "train_station", 6.5),
    ("station-003790", "station", "新宿三丁目駅", "東京都新宿区", None, 139.70, 35.69, "train_station", 5.3),
    ("station-005000", "station", "つつじヶ丘駅", "東京都調布市", None, 139.57, 35.65, "train_station", 4.5),
    ("overture-00000000-0000-4000-8000-000000000001", "poi", "スターバックス 新宿南口店", "東京都渋谷区", None, 139.70, 35.69, "cafe", 0.9),
    ("overture-00000000-0000-4000-8000-000000000002", "poi", "スターバックス 京都駅店", "京都府京都市下京区", None, 135.76, 34.99, "cafe", 0.9),
    ("overture-00000000-0000-4000-8000-000000000003", "poi", "新宿", "大阪府大阪市北区", None, 135.50, 34.70, "restaurant", 0.5),
    # 人のいない設備 (自動販売機)。type で名指ししたときだけ返す
    ("overture-00000000-0000-4000-8000-000000000005", "poi", "サントリー", "東京都渋谷区", None, 139.7001, 35.6901, "rental_kiosk", 0.9),
    # 食品営業許可の台帳がある市区町村で、台帳に載っていない地図データだけの飲食店。include_unlisted のときだけ返す
    ("overture-00000000-0000-4000-8000-000000000006", "poi", "台帳なし食堂", "東京都新宿区", None, 139.7002, 35.6902, "restaurant", 0.5),
    # 公的な一覧と Overture の両方にある役所。Overture の方は same_places で索引から外れる
    ("public-131041-0123456789ab", "poi", "新宿区役所", "東京都新宿区", None, 139.7036, 35.6938, "government_office", 1.5),
    ("overture-00000000-0000-4000-8000-000000000004", "poi", "新宿区役所", "東京都新宿区", None, 139.7037, 35.6939, "government_office", 0.9),
]

# 無くなった場所の ID と、今の場所の source_key。新宿区役所は、公的な一覧に載る前の ID でも引ける
PREVIOUS_IDS = {"00000000-0000-4000-8000-0000000000a1": "public-131041-0123456789ab"}

# 場所の source_key と、ほかのデータでの ID。1 つの ID が 2 つの場所に付く例も入れる
IDENTIFIERS = [
    ("city-131041", "wikidata", "Q179645"),
    ("city-131041", "jp.local_government_code", "131041"),
    ("city-131041", "geonameid", "1852083"),
    ("public-131041-0123456789ab", "fsq_place_id", "000000000000000000000001"),
    ("station-003766", "fsq_place_id", "000000000000000000000001"),
    ("station-003766", "jp.station_group_code", "003766"),
]

# 英語・中国語 (簡体字・繁体字)・韓国語の名前 (本番は Wikidata の名前)
OTHER_NAMES = {
    "city-131041": ("Shinjuku", "新宿区", "新宿區", "신주쿠구"),
    "station-003766": ("Shinjuku Station", "新宿站", "新宿站", "신주쿠역"),
}

# 所在地のローマ字 (本番はアドレス・ベース・レジストリ)。都道府県と旧市町村には付けない
ADDRESS_EN = {"東京都": "Tokyo", "東京都新宿区": "Shinjuku-ku, Tokyo", "東京都渋谷区": "Shibuya-ku, Tokyo"}

# 本番の reference/brand_alias.csv から、テストで使うものだけ
BRAND_ALIASES = {place_key.fold("スターバックス"): ["スタバ"]}

READINGS = {
    "新宿": "シンジュク",
    "新宿三丁目": "シンジュクサンチョウメ",
    "つつじヶ丘": "ツツジガオカ",
    "スターバックス 新宿南口店": "スターバックスシンジュクミナミグチテン",
    "スターバックス 京都駅店": "スターバックスキョウトエキテン",
}


def main():
    FIXTURE.mkdir(exist_ok=True)
    columns = ["source_key", "kind", "name", "address", "reading", "longitude", "latitude", "primary_type", "importance"]
    places = [
        _with_id(dict(zip(columns, p)))
        | dict(zip(place_key.OTHER_NAMES, OTHER_NAMES.get(p[0], (None,) * 4)))
        | {"address_en": None if p[1] == "former_city" else ADDRESS_EN.get(p[3])}
        | {"registry_unlisted": p[2] == "台帳なし食堂"}
        for p in PLACES
    ]
    same = same_places(
        (p["place_id"], p["name"], p["longitude"], p["latitude"], p["importance"], p["primary_type"], False) for p in places
    )
    left_out = {place_id for place_id, _ in same}
    keys = [
        {"key": key, "whole": whole, **{c: p[c] for c in place_key.COLUMNS}, "key_bucket": place_key.key_bucket(key)}
        for p in places
        if p["place_id"] not in left_out and place_key.has_keys(p["kind"])
        for key, whole in place_key.keys_of(
            p["kind"], p["name"], p["reading"], lambda t: READINGS.get(t, ""),
            brand="スターバックス" if p["name"].startswith("スターバックス") else None,
            aliases=BRAND_ALIASES,
            other_names=[p[c] for c in place_key.OTHER_NAMES],
        )
    ]
    con = duckdb.connect()
    con.execute("SET threads = 1")
    con.execute("CREATE TABLE place_keys AS SELECT * REPLACE (place_id::VARCHAR AS place_id) FROM read_json_auto(?)", [_json(keys)])
    # prefix_places は 4,096 行を超える接頭辞に作る。テストでは「シ」と「ト」だけに作る (本番の prefix_places.sql と同じ並び)。
    # 「ト」の東京都は所在地が無いので、address が NULL になりうる列として索引に入る
    con.execute("""
        CREATE TABLE prefix_places AS
        SELECT prefix, * EXCLUDE (prefix, key, whole, key_bucket, score), score FROM (
            SELECT *, importance + CASE WHEN key = prefix AND whole THEN 1 ELSE 0 END AS score
            FROM (VALUES ('シ'), ('ト')) AS p(prefix) JOIN place_keys ON starts_with(key, prefix)
            QUALIFY row_number() OVER (PARTITION BY prefix, place_id ORDER BY score DESC) = 1
        ) ORDER BY prefix, score DESC
    """)
    # places は詳細を引く表。本番と同じく place_id の順
    con.execute("CREATE TABLE place_base AS SELECT * REPLACE (place_id::VARCHAR AS place_id) FROM read_json_auto(?)", [_json(places)])
    con.execute("""
        CREATE TABLE places AS
        SELECT place_id, 'JP' AS country, source, source_id, kind, name,
            name_en::VARCHAR AS name_en, name_zh_hans::VARCHAR AS name_zh_hans, name_zh_hant::VARCHAR AS name_zh_hant,
            name_ko::VARCHAR AS name_ko, address, address_en::VARCHAR AS address_en, reading,
            CASE WHEN kind = 'city' THEN source_id END AS local_government_code,
            longitude, latitude, primary_type,
            CASE WHEN source_id = '003766' THEN 'JR山手線・小田急小田原線' END AS lines,
            importance,
            CASE WHEN primary_type = 'cafe' THEN '03-0000-0000' END AS phone,
            CASE WHEN primary_type = 'cafe' THEN 'https://example.com/a https://example.com/b' END AS websites,
            CASE WHEN primary_type = 'cafe' THEN 'スターバックス' END AS brand,
            CASE primary_type WHEN 'cafe' THEN '76' WHEN 'restaurant' THEN '76' END AS industry_code,
            CASE primary_type WHEN 'cafe' THEN '7671' WHEN 'restaurant' THEN '7611' END AS industry_detail_code,
            CASE primary_type WHEN 'cafe' THEN '喫茶店' WHEN 'restaurant' THEN '食堂，レストラン（専門料理店を除く）' END
                AS industry_detail_name,
            CASE WHEN primary_type = 'cafe' THEN 'Mo-Su 07:00-22:00' END AS opening_hours,
            registry_unlisted,
            CASE WHEN primary_type = 'cafe' THEN 'Q1' END AS wikidata_id,
            CASE WHEN primary_type = 'cafe' THEN 'https://upload.wikimedia.org/a/640px-A.jpg' END AS photo_url,
            CASE WHEN primary_type = 'cafe' THEN 640 END AS photo_width,
            CASE WHEN primary_type = 'cafe' THEN 480 END AS photo_height,
            CASE WHEN primary_type = 'cafe' THEN 'Example' END AS photo_author,
            CASE WHEN primary_type = 'cafe' THEN 'CC BY-SA 4.0' END AS photo_license,
            CASE WHEN primary_type = 'cafe' THEN 'https://creativecommons.org/licenses/by-sa/4.0' END AS photo_license_url,
            CASE WHEN primary_type = 'cafe' THEN 'https://commons.wikimedia.org/wiki/File:A.jpg' END AS photo_source_url
        FROM place_base
    """)
    con.execute("CREATE TABLE same_places AS SELECT * FROM (VALUES " + ", ".join(f"('{a}', '{b}')" for a, b in same) + ") AS t(place_id, same_as)")
    con.execute(
        "CREATE TABLE place_id_successors AS SELECT * FROM (VALUES "
        + ", ".join(f"('{previous}', '{place_uuid(f'jp-{key}')}')" for previous, key in PREVIOUS_IDS.items())
        + ") AS t(previous_place_id, place_id)"
    )
    con.execute(
        "CREATE TABLE place_identifiers AS SELECT * FROM (VALUES "
        + ", ".join(f"('{place_uuid(f'jp-{key}')}', '{id_type}', '{value}')" for key, id_type, value in IDENTIFIERS)
        + ") AS t(place_id, id_type, id_value)"
    )
    # nearby_places は本番の nearby_places.sql と同じ式で cell を作る
    sql = (
        (ROOT / "models/search/mart/nearby_places.sql")
        .read_text()
        .replace("{{ ref('places') }}", "places")
        .replace("{{ ref('same_places') }}", "same_places")
    )
    con.execute(f"CREATE TABLE nearby_places AS {sql}")
    # place_keys は本番と同じく key_bucket ごとのファイルに分ける (place_keys/key_bucket=N/data_0.parquet)
    shutil.rmtree(FIXTURE / "place_keys", ignore_errors=True)
    con.execute(
        f"COPY (SELECT * FROM place_keys ORDER BY key_bucket, key, importance DESC, place_id) TO '{FIXTURE / 'place_keys'}' "
        "(FORMAT parquet, PARTITION_BY (key_bucket), ROW_GROUP_SIZE 4096, COMPRESSION zstd)"
    )
    for table, order in (
        ("prefix_places", "prefix, score DESC"),
        ("places", "place_id"),
        ("place_id_successors", "previous_place_id"),
        ("place_identifiers", "place_id, id_type, id_value"),
        ("nearby_places", "cell, place_id"),
    ):
        con.execute(
            f"COPY (SELECT * FROM {table} ORDER BY {order}) TO '{FIXTURE / table}.parquet' "
            "(FORMAT parquet, ROW_GROUP_SIZE 4096, COMPRESSION zstd)"
        )


def _with_id(place: dict) -> dict:
    """places.sql と同じく、source_key から出典・出典のコード・ID を作る"""
    key = place.pop("source_key")
    source, source_id = key.split("-", 1)
    place_id = source_id if source == "overture" else place_uuid(f"jp-{key}")
    return {"place_id": place_id, "source": source, "source_id": source_id, **place}


def _json(rows) -> str:
    path = FIXTURE / "rows.json"
    path.write_text(json.dumps(rows, ensure_ascii=False))
    return str(path)


if __name__ == "__main__":
    main()
    (FIXTURE / "rows.json").unlink()
