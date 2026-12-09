-- 索引の種類はすべて types.json にある。Overture が新しい分類を足したら、types.json に表示名を付けて足す
SELECT primary_type, count(*) AS places
FROM {{ ref('places') }}
WHERE primary_type NOT IN (SELECT type FROM read_json('reference/types.json'))
GROUP BY primary_type
