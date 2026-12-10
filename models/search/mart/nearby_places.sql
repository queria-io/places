-- 座標の周りの場所を引くための表。1 行が 1 件の場所で、cell の順に並べる。
-- cell はズーム 14 のタイル (約 2km 四方) の x と y をビットごとに交互に並べた値 (Z 順)。近いタイルは近い行に入る。
-- 店 (Overture と、台帳・公式の店舗一覧だけにある店) は数が多い (東京駅のタイルで 4,405 件、公的な一覧の場所は 189 件) ので、店の cell には 2^28 を足して
-- 後ろにまとめる。種類を公的な一覧の場所 (駅・避難場所・病院など) に絞った問い合わせは、POI を読まずに済む。
-- 別の出典が同じ場所を持つもの (same_places) と、今は無い旧市町村 (former_city) は除く。
-- 産業分類の列は、/v1/nearby の industry で絞るために持つ。registry_unlisted は、既定で返さない店を Worker が除くために持つ。
-- Worker (worker/src/nearby.ts) は同じ式で cell を作って読む
SELECT
    ((CASE WHEN source IN ('overture', 'poi') THEN 268435456 ELSE 0 END)
        + list_sum(list_transform(range(14), lambda i:
            (((tx >> i) & 1) << (2 * i)) + (((ty >> i) & 1) << (2 * i + 1))
        )))::INTEGER AS cell,
    place_id, source, kind, name, name_en, name_zh_hans, name_zh_hant, name_ko, address, address_en, longitude, latitude, primary_type, importance,
    industry_code, industry_detail_code, registry_unlisted
FROM (
    SELECT
        *,
        floor((longitude + 180) / 360 * 16384)::BIGINT AS tx,
        floor((1 - ln(tan(radians(latitude)) + 1 / cos(radians(latitude))) / pi()) / 2 * 16384)::BIGINT AS ty
    FROM {{ ref('places') }}
    WHERE latitude BETWEEN -85 AND 85
        AND place_id NOT IN (SELECT place_id FROM {{ ref('same_places') }})
        AND kind <> 'former_city'
)
ORDER BY cell, place_id
