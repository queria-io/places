-- 前方一致する検索キーが多い接頭辞の上位の候補。1 行が 1 つの接頭辞の 1 件の候補で、接頭辞ごとに上位 20 件と、
-- 公的な一覧の種類 (駅・病院など) ごとの上位 20 件を持つ。
-- 短い入力 (「シ」「新宿」) やよくある語 (「トウキョウ」) は前方一致する行が数万行になり、place_keys を範囲で読むと重い。
-- 前方一致が 4,096 行 (place_keys の 1 つの行グループ) を超える接頭辞だけを、キーの長さ (60 文字) まで、ここに前もって並べておく。
-- 種類ごとの上位は、種類で絞った問い合わせ (駅だけ) が上位 20 件に入らない種類でも答えられるように持つ。
-- Overture の種類は数が多いので、種類ごとの上位は持たない。
-- 人のいない設備 (types.json の unattended: 自動販売機・ATM など) は既定で返さないので、ここに並べない。
-- 同じ名前の設備 (「サントリー」の自動販売機) が上位を埋めて、店が出なくなるのを防ぐ。
-- 台帳に載っていない地図データだけの飲食店 (registry_unlisted) も既定で返さないので、並べない
-- 並びは Worker と同じく、importance にキーが入力と完全に一致したとき 1 を足した値の大きい順。
-- 接頭辞と場所の組を先に 1 行にしてから並べ、メモリを抑える
WITH prefixes AS (
    SELECT left(key, n) AS prefix, n
    FROM {{ ref('place_keys') }}, range(1, 61) AS r(n)
    WHERE length(key) >= n
    GROUP BY ALL
    HAVING count(*) > 4096
),

matched AS (
    SELECT
        p.prefix,
        k.place_id,
        any_value(k.source) AS source,
        any_value(k.primary_type) AS primary_type,
        max(k.importance + CASE WHEN k.key = p.prefix AND k.whole THEN 1 ELSE 0 END) AS score
    FROM {{ ref('place_keys') }} AS k, range(1, 61) AS r(n)
    INNER JOIN prefixes AS p ON p.n = r.n AND p.prefix = left(k.key, r.n)
    WHERE length(k.key) >= r.n
        AND k.primary_type NOT IN (SELECT type FROM read_json('reference/types.json') WHERE unattended)
        AND NOT k.registry_unlisted
    GROUP BY ALL
),

top AS (
    SELECT prefix, place_id, score FROM matched
    QUALIFY row_number() OVER (PARTITION BY prefix ORDER BY score DESC, place_id) <= 20
        OR (source NOT IN ('overture', 'poi')
            AND row_number() OVER (PARTITION BY prefix, primary_type ORDER BY score DESC, place_id) <= 20)
),

places AS (
    SELECT * EXCLUDE (key, whole, key_bucket) FROM {{ ref('place_keys') }}
    WHERE place_id IN (SELECT place_id FROM top)
    QUALIFY row_number() OVER (PARTITION BY place_id ORDER BY key) = 1
)

SELECT t.prefix, p.*, t.score
FROM top AS t
INNER JOIN places AS p USING (place_id)
ORDER BY t.prefix, t.score DESC, t.place_id
