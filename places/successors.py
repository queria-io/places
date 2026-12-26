"""無くなった場所の ID から、今の ID への対応 (models/search/mart/place_id_successors.py)。

無くなった ID は、次のどちらかで今の場所に結び付ける。名前と位置では結び付けない。
- 前の場所の poi_id と同じか、poi.places.place_id_successors でその後継になった poi_id を持つ場所
- 前の場所の出典の ID (Overture の GERS ID・Wikidata の項目) を、poi.places.place_source_ids で持つ場所
相手が 1 つに決まらない ID は載せない。
"""

# previous: 前のビルドの places、recorded: 前のビルドの place_id_successors、places: 今の places、
# source_ids と poi_successors: poi の place_source_ids と place_id_successors
SUCCESSORS = """
WITH previous AS (SELECT * FROM {previous}),
recorded AS (SELECT * FROM {recorded}),
current AS (SELECT place_id, poi_id FROM {places}),
source_ids AS (SELECT * FROM {source_ids}),
poi_successors AS (SELECT * FROM {poi_successors}),

gone AS (SELECT place_id, source, source_id, poi_id FROM previous ANTI JOIN current USING (place_id)),

same_poi AS (
    SELECT poi_id AS previous_poi_id, poi_id FROM current WHERE poi_id IS NOT NULL
    UNION ALL
    SELECT previous_poi_id, poi_id FROM poi_successors
),

candidate AS (
    SELECT g.place_id AS previous_place_id, c.place_id
    FROM gone AS g
    JOIN same_poi AS s ON s.previous_poi_id = g.poi_id
    JOIN current AS c ON c.poi_id = s.poi_id
    UNION ALL
    SELECT g.place_id, c.place_id
    FROM gone AS g
    JOIN source_ids AS i ON i.source = g.source AND i.source_id = g.source_id
    JOIN current AS c ON c.poi_id = i.poi_id
    WHERE g.source IN ('overture', 'wikidata')
),

moved AS (
    SELECT previous_place_id, min(place_id) AS place_id
    FROM candidate
    GROUP BY previous_place_id
    HAVING count(DISTINCT place_id) = 1
),

-- 前のビルドまでの行。今の ID がまた変わったときは付け替え、相手が無くなった行と、前の ID が戻った行は落とす
kept AS (
    SELECT r.previous_place_id, coalesce(c.place_id, m.place_id) AS place_id, r.changed_at
    FROM recorded AS r
    LEFT JOIN current AS c ON c.place_id = r.place_id
    LEFT JOIN moved AS m ON m.previous_place_id = r.place_id
    WHERE coalesce(c.place_id, m.place_id) IS NOT NULL
        AND r.previous_place_id NOT IN (SELECT place_id FROM current)
)

SELECT previous_place_id, place_id, changed_at FROM kept
UNION ALL
SELECT previous_place_id, place_id, now() AS changed_at FROM moved
WHERE previous_place_id NOT IN (SELECT previous_place_id FROM kept)
ORDER BY previous_place_id
"""

PREVIOUS = "place_id, source, source_id, poi_id"
RECORDED = "previous_place_id, place_id, changed_at"
EMPTY_RECORDED = """
SELECT NULL::VARCHAR AS previous_place_id, NULL::VARCHAR AS place_id, NULL::TIMESTAMPTZ AS changed_at WHERE false
"""


def successors_sql(**tables: str) -> str:
    """元の表 (か、かっこで囲んだ SELECT) を名前ごとに渡して、対応表を作る SQL を返す"""
    return SUCCESSORS.format(**tables)
