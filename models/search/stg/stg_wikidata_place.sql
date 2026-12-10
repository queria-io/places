-- 都道府県・市区町村・駅に当てる Wikidata の項目。全国地方公共団体コード (P429)、座標 (P625)、日本語の名前と別名、
-- 種類 (P31) が駅・停留場か
WITH coord AS (
    SELECT id, latitude AS lat, longitude AS lng
    FROM wikidata.items.statements
    WHERE property = 'P625' AND snak_type = 'value' AND rank <> 'deprecated' AND latitude IS NOT NULL
    QUALIFY row_number() OVER (PARTITION BY id ORDER BY rank = 'preferred' DESC, ordinal) = 1
),

station AS (
    SELECT DISTINCT s.id
    FROM wikidata.items.statements AS s
    INNER JOIN wikidata.items.labels AS l ON l.id = s.value AND l.language = 'ja' AND l.kind = 'label'
    WHERE s.property = 'P31' AND s.rank <> 'deprecated' AND regexp_matches(l.text, '駅|停留場')
        AND NOT regexp_matches(l.text, 'かつての|廃駅')
),

lg AS (
    SELECT id, any_value(value) AS lg_code
    FROM wikidata.items.statements
    WHERE property = 'P429' AND snak_type = 'value' AND rank <> 'deprecated'
    GROUP BY id
)

SELECT
    i.id AS wikidata_id,
    i.label_ja AS name,
    lg.lg_code,
    c.lat,
    c.lng,
    station.id IS NOT NULL AS is_station
FROM wikidata.items.items AS i
LEFT JOIN lg USING (id)
LEFT JOIN coord AS c USING (id)
LEFT JOIN station USING (id)
WHERE i.label_ja IS NOT NULL AND (lg.lg_code IS NOT NULL OR station.id IS NOT NULL)
