-- 前方一致する検索キーが多い接頭辞の上位の候補。1 行が 1 つの接頭辞の 1 件の候補で、接頭辞ごとに上位 20 件と、
-- 種類 (primary_type) ごとの上位 20 件を持つ。
-- 短い入力 (「シ」「新宿」) やよくある語 (「トウキョウ」) は前方一致する行が数万行になり、place_key を範囲で読むと重い。
-- 前方一致が 4,096 行 (place_key の 1 つの行グループ) を超える接頭辞だけを、キーの長さ (60 文字) まで、ここに前もって並べておく。
-- 種類ごとの上位は、種類で絞った問い合わせ (駅だけ) が上位 20 件に入らない種類でも答えられるように持つ。
-- 並びは Worker と同じく、importance にキーが入力と完全に一致したとき 1 を足した値の大きい順
WITH prefixes AS (
    SELECT left(key, n) AS prefix, count(*) AS matches
    FROM {{ ref('place_key') }}, range(1, 61) AS r(n)
    WHERE length(key) >= n
    GROUP BY ALL
    HAVING count(*) > 4096
),

ranked AS (
    SELECT
        p.prefix,
        k.* EXCLUDE (key, whole),
        k.importance + CASE WHEN k.key = p.prefix AND k.whole THEN 1 ELSE 0 END AS score
    FROM prefixes AS p
    INNER JOIN {{ ref('place_key') }} AS k ON starts_with(k.key, p.prefix)
    QUALIFY row_number() OVER (PARTITION BY p.prefix, k.place_id ORDER BY score DESC) = 1
)

SELECT * EXCLUDE (overall, by_type) FROM (
    SELECT
        *,
        row_number() OVER (PARTITION BY prefix ORDER BY score DESC, place_id) AS overall,
        row_number() OVER (PARTITION BY prefix, primary_type ORDER BY score DESC, place_id) AS by_type
    FROM ranked
)
WHERE overall <= 20 OR by_type <= 20
ORDER BY prefix, score DESC, place_id
