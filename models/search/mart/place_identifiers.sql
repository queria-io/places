-- 場所と、ほかのデータでの ID の組。1 行が 1 つの場所の 1 つの ID。
-- 元の表にある対応だけを使い、名前と位置では新しく対応させない。
-- 店は poi の出典の ID (重複としてまとめた Overture の行も入る)、都道府県と市区町村は area_profile の ID を使う。
-- id_type は番号の名前。日本だけのコードは jp. を付ける
WITH area AS (
    SELECT code.id_value AS local_government_code,
        -- area_profile の前の名前 geonames も受ける
        if(other.id_type = 'geonames', 'geonameid', other.id_type) AS id_type, other.id_value
    FROM {{ ref('stg_area_identifier') }} AS code
    JOIN {{ ref('stg_area_identifier') }} AS other USING (country, area_id_type, area_id)
    WHERE code.country = 'JP' AND code.id_type = 'jp.local_government_code'
        AND other.id_type IN ('geonameid', 'geonames', 'iso_3166_2', 'osm_relation', 'wikidata')
),

identifier AS (
    SELECT place_id, 'gers' AS id_type, source_id AS id_value
    FROM {{ ref('places') }} WHERE source = 'overture'
    UNION
    SELECT p.place_id, CASE i.source WHEN 'overture' THEN 'gers' WHEN 'foursquare' THEN 'fsq_place_id' ELSE i.source END, i.source_id
    FROM {{ ref('places') }} AS p
    JOIN {{ ref('stg_poi_place_source_id') }} AS i USING (poi_id)
    WHERE i.source IN ('overture', 'foursquare', 'alltheplaces')
    UNION
    SELECT place_id, 'wikidata', wikidata_id
    FROM {{ ref('places') }} WHERE wikidata_id IS NOT NULL
    UNION
    SELECT p.place_id, a.id_type, a.id_value
    FROM {{ ref('places') }} AS p
    JOIN area AS a USING (local_government_code)
    WHERE p.kind IN ('prefecture', 'city')
    UNION
    SELECT place_id, 'jp.local_government_code', local_government_code
    FROM {{ ref('places') }} WHERE kind IN ('prefecture', 'city')
    UNION
    SELECT place_id, CASE source WHEN 'station' THEN 'jp.station_group_code' ELSE 'jp.school_code' END, source_id
    FROM {{ ref('places') }} WHERE source IN ('station', 'school')
)

SELECT place_id, id_type, id_value
FROM identifier
ORDER BY place_id, id_type, id_value
