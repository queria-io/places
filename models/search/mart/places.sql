-- 候補にする場所。1 行が 1 か所で、都道府県・市区町村・旧市町村・町字 (大字・町)・駅・施設を 1 つの表に並べる。
-- importance は並べるときの重みで、使われる量の常用対数 (都道府県・市区町村・町字は人口、駅は乗降客数)。
-- 人口などの量の無いものは固定の値にする: 湖沼 3、旧市町村 2、公的な一覧の施設 1.5、バス停 1。
-- Overture の施設は確からしさ (0〜1) で、ほかのどれよりも後ろに並ぶ。
-- 公的な一覧のある種類 (駅・学校・病院と診療所・公民館・湖沼) は公的な一覧を使い、Overture の同じ種類は除く
WITH small_area AS (
    SELECT prefecture_code || city_code AS code5, area_name, population
    FROM {{ ref('stg_e_stat_small_area') }}
    WHERE area_name IS NOT NULL
),

city_population AS (
    SELECT code5, sum(population) AS population FROM small_area GROUP BY code5
),

-- 都道府県・市区町村の Wikidata の項目。全国地方公共団体コード (P429) と名前が同じもの (都庁などの同じコードの項目を除く)
wikidata_lg AS (
    SELECT lg_code, name, min(wikidata_id) AS wikidata_id
    FROM {{ ref('stg_wikidata_place') }}
    WHERE lg_code IS NOT NULL
    GROUP BY lg_code, name
),

pref AS (
    SELECT
        'pref-' || p.prefecture_code AS source_key,
        'prefecture' AS kind,
        p.prefecture AS name,
        NULL AS address,
        p.prefecture_kana AS reading,
        p.local_government_code AS local_government_code,
        ST_X(p.geometry) AS longitude,
        ST_Y(p.geometry) AS latitude,
        'prefecture' AS primary_type,
        NULL AS lines,
        log10(1 + (SELECT sum(population) FROM city_population c WHERE left(c.code5, 2) = p.prefecture_code))
            AS importance,
        w.wikidata_id
    FROM {{ ref('stg_address_br_pref') }} AS p
    LEFT JOIN wikidata_lg AS w ON w.lg_code = p.local_government_code AND w.name = p.prefecture
    WHERE p.geometry IS NOT NULL
),

-- 政令市は市の行と区の行の両方を候補にする。市の行の人口は、同じ都道府県・同じ市の名前の区の行の合計
-- (区のコードは市のコードと頭 4 桁が同じとは限らない。横浜市 14100 の区は 14101〜14118)
wards AS (
    SELECT prefecture, city, city_code
    FROM {{ ref('stg_address_br_city') }}
    WHERE ward IS NOT NULL
),

city AS (
    SELECT
        'city-' || c.local_government_code AS source_key,
        'city' AS kind,
        c.city || coalesce(c.ward, '') AS name,
        c.prefecture || coalesce(c.county, '') AS address,
        c.city_kana || coalesce(c.ward_kana, '') AS reading,
        c.local_government_code AS local_government_code,
        ST_X(c.geometry) AS longitude,
        ST_Y(c.geometry) AS latitude,
        'municipality' AS primary_type,
        NULL AS lines,
        log10(1 + coalesce(
            (SELECT population FROM city_population p WHERE p.code5 = c.city_code),
            (SELECT sum(w.population) FROM city_population w
             INNER JOIN wards AS d ON d.city_code = w.code5
             WHERE d.prefecture = c.prefecture AND d.city = c.city AND c.ward IS NULL),
            0
        )) AS importance,
        w.wikidata_id
    FROM {{ ref('stg_address_br_city') }} AS c
    LEFT JOIN wikidata_lg AS w ON w.lg_code = c.local_government_code AND w.name = c.city || coalesce(c.ward, '')
    WHERE c.geometry IS NOT NULL
),

-- 町字は大字・町の単位にまとめる。丁目・小字の代表点を平均して 1 点にする
oaza AS (
    SELECT
        local_government_code,
        left(street_address_id, 4) AS oaza_id,
        any_value(prefecture || coalesce(county, '') || city || coalesce(ward, '')) AS address,
        any_value(larger_section_town) AS name,
        any_value(larger_section_town_kana) AS reading,
        avg(ST_X(geometry)) AS lng,
        avg(ST_Y(geometry)) AS lat
    FROM {{ ref('stg_address_br_town') }}
    WHERE larger_section_town IS NOT NULL AND geometry IS NOT NULL AND confirmation_status_code <> '3'
    GROUP BY local_government_code, left(street_address_id, 4)
),

-- 町字の人口は、国勢調査の小地域のうち名前が大字と同じか「大字 + 丁目」のものの合計
town_population AS (
    SELECT o.local_government_code, o.oaza_id, sum(s.population) AS population
    FROM oaza AS o
    INNER JOIN small_area AS s
        ON s.code5 = left(o.local_government_code, 5)
        AND (
            s.area_name = regexp_replace(o.name, '^大?字', '')
            OR regexp_full_match(s.area_name, regexp_replace(o.name, '^大?字', '') || '[０-９0-9一二三四五六七八九十]+丁目')
        )
    GROUP BY o.local_government_code, o.oaza_id
),

town AS (
    SELECT
        'town-' || o.local_government_code || '-' || o.oaza_id AS source_key,
        'town' AS kind,
        o.name,
        o.address,
        o.reading,
        o.local_government_code,
        o.lng AS longitude,
        o.lat AS latitude,
        'machiaza' AS primary_type,
        NULL AS lines,
        log10(1 + coalesce(p.population, 0)) AS importance
    FROM oaza AS o
    LEFT JOIN town_population AS p USING (local_government_code, oaza_id)
),

passenger AS (
    SELECT station_code, passenger_count
    FROM {{ ref('stg_nlftp_station_passenger') }}
    WHERE passenger_count IS NOT NULL
    QUALIFY row_number() OVER (PARTITION BY station_code ORDER BY year DESC) = 1
),

-- 乗換駅 (station_group_code) を 1 件にまとめる。代表点は路線ごとの点の平均
station_group AS (
    SELECT
        s.station_group_code,
        any_value(s.station_name) AS name,
        string_agg(DISTINCT s.line_name, '・' ORDER BY s.line_name) AS lines,
        avg(ST_X(s.geometry)) AS lng,
        avg(ST_Y(s.geometry)) AS lat,
        coalesce(sum(p.passenger_count), 0) AS passengers
    FROM {{ ref('stg_nlftp_station') }} AS s
    LEFT JOIN passenger AS p USING (station_code)
    GROUP BY s.station_group_code
),

-- 駅の Wikidata の項目。種類が駅・停留場で、名前が同じ (「駅」を付けて比べる) 800m 以内の項目のうち最も近いもの
wikidata_station AS (
    SELECT g.station_group_code, w.wikidata_id
    FROM station_group AS g
    INNER JOIN {{ ref('stg_wikidata_place') }} AS w
        ON w.is_station
        AND w.name = CASE WHEN g.name LIKE '%駅' THEN g.name ELSE g.name || '駅' END
        AND abs(w.lat - g.lat) < 0.008 AND abs(w.lng - g.lng) < 0.01
    WHERE 6371000 * radians(sqrt(power((w.lng - g.lng) * cos(radians(g.lat)), 2) + power(w.lat - g.lat, 2))) <= 800
    QUALIFY row_number() OVER (
        PARTITION BY g.station_group_code
        ORDER BY power((w.lng - g.lng) * cos(radians(g.lat)), 2) + power(w.lat - g.lat, 2), w.wikidata_id
    ) = 1
),

station AS (
    SELECT
        'station-' || g.station_group_code AS source_key,
        'station' AS kind,
        -- 路面電車には「広島駅」のように「駅」まで名前のうちの停留場がある。重ねて「駅駅」にしない
        CASE WHEN g.name LIKE '%駅' THEN g.name ELSE g.name || '駅' END AS name,
        m.prefecture || coalesce(m.county, '') || m.city_and_county || coalesce(m.ward, '') AS address,
        NULL AS reading,
        -- 国土数値情報の行政区域は 5 桁。検査数字を付けて 6 桁にする
        {{ local_government_code('m.city_code') }} AS local_government_code,
        g.lng AS longitude,
        g.lat AS latitude,
        'train_station' AS primary_type,
        g.lines,
        log10(1 + g.passengers) AS importance,
        w.wikidata_id
    FROM station_group AS g
    LEFT JOIN {{ ref('stg_nlftp_municipality') }} AS m ON ST_Contains(m.geometry, ST_Point(g.lng, g.lat))
    LEFT JOIN wikidata_station AS w USING (station_group_code)
    QUALIFY row_number() OVER (PARTITION BY g.station_group_code ORDER BY m.city_code) = 1
),

-- 合併などで無くなった市区町村。所在地には当時の都道府県と郡に、今の市区町村を添える
former_city AS (
    SELECT
        'former-' || f.geoshape_city_id AS source_key,
        'former_city' AS kind,
        f.name || f.suffix AS name,
        -- 政令市は区まで書くと一部の区だけを指すので、市までにする
        f.prefecture || coalesce(f.county_or_city, '') || coalesce('（現 ' || c.city || '）', '') AS address,
        NULL AS reading,
        f.current_local_government_code AS local_government_code,
        f.longitude,
        f.latitude,
        'former_municipality' AS primary_type,
        NULL AS lines,
        2.0 AS importance
    FROM {{ ref('stg_codh_municipality') }} AS f
    LEFT JOIN {{ ref('stg_address_br_city') }} AS c ON c.local_government_code = f.current_local_government_code
    WHERE NOT f.is_current AND f.longitude IS NOT NULL
    QUALIFY row_number() OVER (PARTITION BY f.geoshape_city_id ORDER BY f.valid_to DESC) = 1
),

-- 施設は Queria の「営業中の店（統合 POI）」(poi) だけから作る。poi.places.places が店と公的な一覧の施設、
-- poi.places.landmarks が店でない場所 (ATM・駐車場・公園・寺社など Overture の行と、バス停・湖沼・指定緊急避難場所)。
-- 店の種類の対応。AllThePlaces（各社の公式の店舗一覧）の分類と、dataset-poi の産業分類の中分類から種類を決める
alltheplaces_type (category, primary_type) AS (
    VALUES
        ('shop=convenience', 'convenience_store'), ('shop=supermarket', 'food_and_beverage_store'),
        ('shop=confectionery', 'food_and_beverage_store'), ('shop=chocolate', 'food_and_beverage_store'),
        ('shop=coffee', 'food_and_beverage_store'), ('amenity=fast_food', 'fast_food_restaurant'),
        ('amenity=restaurant', 'restaurant'), ('amenity=cafe', 'cafe'), ('amenity=pub', 'bar'),
        ('amenity=ice_cream', 'casual_eatery'), ('amenity=pharmacy', 'pharmacy_and_drug_store'),
        ('shop=chemist', 'pharmacy_and_drug_store'), ('shop=cosmetics', 'personal_care_and_beauty_store'),
        ('shop=optician', 'vision_or_eye_care_clinic'), ('shop=furniture', 'shopping'),
        ('shop=sports', 'sporting_goods_store'), ('shop=toys', 'toys_and_games_store'),
        ('shop=games', 'toys_and_games_store'), ('shop=anime', 'arts_crafts_and_hobby_store'),
        ('shop=jewelry', 'fashion_and_apparel_store'), ('shop=watches', 'fashion_and_apparel_store'),
        ('shop=fashion_accessories', 'fashion_and_apparel_store'), ('shop=variety_store', 'discount_store'),
        ('shop=clothes', 'fashion_and_apparel_store'), ('shop=shoes', 'fashion_and_apparel_store'),
        ('shop=mobile_phone', 'electronics_store'), ('shop=electronics', 'electronics_store'),
        ('shop=bicycle', 'sporting_goods_store'), ('shop=car', 'auto_dealer'), ('shop=car_parts', 'vehicle_parts_store'),
        ('shop=motorcycle', 'auto_dealer'), ('shop=truck', 'auto_dealer'), ('amenity=fuel', 'gas_station'),
        ('shop=car_repair', 'automotive_service'), ('shop=motorcycle_repair', 'automotive_service'),
        ('shop=truck_repair', 'automotive_service'), ('amenity=car_rental', 'rental_service'),
        ('amenity=bank', 'bank_or_credit_union'), ('shop=money_lender', 'financial_service'),
        ('shop=pawnbroker', 'financial_service'), ('amenity=bureau_de_change', 'financial_service'),
        ('shop=lottery', 'specialty_store'), ('shop=funeral_directors', 'family_service'),
        ('shop=dry_cleaning', 'laundry_service'), ('shop=beauty', 'personal_or_beauty_service'),
        ('amenity=clinic', 'primary_care_or_general_clinic'), ('amenity=prep_school', 'tutoring_service'),
        ('amenity=language_school', 'specialty_school'), ('leisure=fitness_centre', 'gym'),
        ('leisure=amusement_arcade', 'arcade'), ('amenity=karaoke_box', 'arts_and_entertainment'),
        ('amenity=cinema', 'movie_theater'), ('tourism=hotel', 'hotel'), ('tourism=hostel', 'lodging'),
        ('office=estate_agent', 'real_estate_service'), ('craft=caterer', 'food_service')
),

-- 産業分類の中分類（と dataset-poi の分類）ごとの種類。業種が Overture の分類と食い違うときに使う
industry_type (industry_code, category_group, primary_type) AS (
    VALUES
        ('76', NULL, 'restaurant'), ('77', NULL, 'restaurant'), ('58', NULL, 'food_and_beverage_store'),
        ('78', 'クリーニング', 'laundry_service'), ('78', '理美容', 'personal_or_beauty_service'),
        ('75', NULL, 'hotel'), ('80', NULL, 'arts_and_entertainment'), ('60', '医療', 'pharmacy_and_drug_store'),
        ('60', '自動車', 'gas_station'), ('89', NULL, 'automotive_service'), ('62', NULL, 'bank_or_credit_union'),
        ('68', NULL, 'real_estate_service'), ('82', NULL, 'specialty_school')
),

-- 公的な一覧の種類ごとの出典の名前 (ID の元の文字列に使う。変えない)
list_source (list_source, source) AS (
    VALUES
        ('care', 'care'), ('disability', 'disability'), ('school', 'school'), ('medical', 'medical_net'),
        ('medical_nlftp', 'medical'), ('public_nlftp', 'public'), ('welfare', 'welfare'),
        ('childcare', 'childcare'), ('public', 'public_city')
),

-- poi.places.places の行。期限切れの許可にだけ対応の付いた店 (closed) は使わない。
-- ID の元 (source_key) は、公的な一覧のコード > 公的な一覧の市区町村コードと名前 > Overture の GERS ID > poi_id の順に採る。
-- 一覧のコードと名前から作る形は、一覧を直接読んでいたときと同じ (学校コード・事業所番号・医療情報ネットの ID はそのまま)
store AS (
    SELECT
        CASE
            WHEN l.source IS NOT NULL AND s.list_code IS NOT NULL THEN l.source || '-' || s.list_code
            WHEN l.source IS NOT NULL
                THEN l.source || '-' || s.city_code || '-' || left(md5(s.name || coalesce('|' || s.full_address, '')), 12)
            WHEN s.overture_id IS NOT NULL THEN 'overture-' || s.overture_id
            ELSE 'poi-' || s.poi_id
        END AS source_key,
        s.poi_id,
        'poi' AS kind,
        s.name,
        c.prefecture || coalesce(c.county, '') || c.city || coalesce(c.ward, '') AS address,
        NULL AS reading,
        s.local_government_code,
        s.longitude,
        s.latitude,
        CASE
            -- 公的な一覧の施設は、一覧の施設の種別 (business_types の先頭) から Overture の分類に当てる
            WHEN s.list_source IN ('childcare', 'welfare') AND regexp_matches(s.business_types, '保育|こども園')
                OR s.business_types LIKE '学校(幼稚園)%' OR s.business_types LIKE '学校(認定こども園)%'
                THEN 'preschool'
            WHEN s.list_source = 'school' AND regexp_matches(s.business_types, '^学校[(](大学|短期大学|高等専門学校)[)]')
                THEN 'college_university'
            WHEN s.list_source = 'school' AND s.business_types LIKE '学校(高等学校)%' THEN 'high_school'
            WHEN s.list_source = 'school' AND s.business_types LIKE '学校(中学校)%' THEN 'middle_school'
            WHEN s.list_source = 'school' AND regexp_matches(s.business_types, '^学校[(](小学校|義務教育学校)[)]')
                THEN 'elementary_school'
            WHEN s.list_source = 'school' AND s.business_types LIKE '学校(特別支援学校)%'
                THEN 'place_of_learning'
            WHEN s.list_source = 'school' THEN 'specialty_school'
            WHEN s.list_source IN ('medical', 'medical_nlftp') AND s.business_types LIKE '%薬局%'
                THEN 'pharmacy_and_drug_store'
            WHEN s.list_source IN ('medical', 'medical_nlftp') AND s.business_types LIKE '%(病院)%' THEN 'hospital'
            WHEN s.list_source IN ('medical', 'medical_nlftp') AND s.business_types LIKE '%歯科%' THEN 'dental_clinic'
            WHEN s.list_source IN ('medical', 'medical_nlftp') AND s.business_types LIKE '%助産所%'
                THEN 'reproductive_perinatal_and_womens_care'
            WHEN s.list_source IN ('medical', 'medical_nlftp') AND s.business_types LIKE '%診療所%'
                THEN 'primary_care_or_general_clinic'
            WHEN s.list_source IN ('care', 'welfare')
                AND regexp_matches(s.business_types, '老人ホーム|老人福祉施設|老人保健施設|共同生活介護|生活支援ハウス')
                THEN 'senior_living_facility'
            WHEN s.list_source IN ('care', 'disability', 'welfare', 'childcare') THEN 'social_or_community_service'
            WHEN s.list_source IN ('public_nlftp', 'public') AND regexp_matches(s.business_types, '公民館|集会')
                THEN 'community_center'
            WHEN s.list_source IN ('public_nlftp', 'public') AND s.business_types LIKE '%図書館%' THEN 'library'
            WHEN s.list_source IN ('public_nlftp', 'public') AND regexp_matches(s.business_types, '博物館|資料館')
                THEN 'museum'
            WHEN s.list_source IN ('public_nlftp', 'public') AND s.business_types LIKE '%公園%' THEN 'park'
            WHEN s.list_source IN ('public_nlftp', 'public') THEN 'government_office'
            -- 業種が Overture の分類と同じ中分類なら、細かい Overture の分類のままにする。食い違えば
            -- 公式の店舗一覧の分類、無ければ中分類の代表の種類にする
            WHEN s.industry_code_source <> 'overture' AND s.industry_code IS DISTINCT FROM s.overture_industry_code
                THEN coalesce(a.primary_type, i.primary_type, ig.primary_type, s.basic_category, 'point_of_interest')
            ELSE coalesce(s.basic_category, 'point_of_interest')
        END AS primary_type,
        NULL AS lines,
        -- Wikidata の項目と対応した場所は 2.0 (Wikidata だけの landmark と同じ)、公的な一覧の施設は 1.5、
        -- 台帳・公式の店舗一覧だけの店は 1.0、Overture と対応した店は Overture の確からしさ
        CASE
            WHEN s.wikidata_id IS NOT NULL THEN 2.0
            WHEN s.list_source IS NOT NULL THEN 1.5
            WHEN s.overture_id IS NULL THEN 1.0
            ELSE s.overture_confidence
        END AS importance,
        -- 元のデータにコードが無く、ID を名前から作った場所。名前が変わると ID も変わる
        s.list_source IS NOT NULL AND s.list_code IS NULL AS id_from_name,
        -- 詳細の属性。poi の列をそのまま使う。店以外の場所は NULL
        s.phone,
        s.websites,
        s.alltheplaces_brand AS brand,
        s.industry_code,
        s.industry_detail_code,
        s.industry_detail_name,
        s.opening_hours,
        -- 食品営業許可の台帳がある市区町村で、台帳に載っていない地図データだけの飲食店。検索の API は既定で返さない
        s.registry_unlisted,
        s.wikidata_id,
        -- チェーンの Wikidata の項目。店の名前にチェーンの名前があるときだけ (別のチェーンに対応した店や運営会社の
        -- 名前の行に、そのチェーンの英語名を付けない)。ハイフン・中黒・空白は比べない (セブンイレブン)
        CASE
            WHEN strpos(regexp_replace(s.name, '[-－‐・･\s　]', '', 'g'), regexp_replace(s.alltheplaces_brand, '[-－‐・･\s　]', '', 'g')) > 0
                THEN s.brand_wikidata
        END AS brand_wikidata
    FROM {{ ref('stg_poi_place') }} AS s
    LEFT JOIN list_source AS l ON l.list_source = s.list_source
    LEFT JOIN alltheplaces_type AS a ON a.category = s.alltheplaces_category
    LEFT JOIN industry_type AS i ON i.industry_code = s.industry_code AND i.category_group = s.category_group
    LEFT JOIN industry_type AS ig ON ig.industry_code = s.industry_code AND ig.category_group IS NULL
    LEFT JOIN {{ ref('stg_address_br_city') }} AS c ON c.local_government_code = s.local_government_code
    WHERE s.status <> 'closed' AND s.name IS NOT NULL AND s.latitude IS NOT NULL
    -- 一覧に同じコードで複数の行がある施設 (同じ学校コードの分校など) は 1 件にする
    QUALIFY row_number() OVER (PARTITION BY source_key ORDER BY s.poi_id) = 1
),

-- poi.places.landmarks の行。Overture の行は GERS ID、一覧の行はコード (避難場所の共通 ID) か、市区町村コードと名前から
-- ID を作る。同じ市区町村の同じ名前のバス停 (上りと下り) と湖沼 (1 つの湖の複数の面) は 1 件にまとめ、座標はその平均にする
landmark AS (
    SELECT
        CASE
            WHEN source = 'overture' THEN 'overture-' || source_id
            ELSE source || '-' || coalesce(source_id, l.city_code || '-' || left(md5(name), 12))
        END AS source_key,
        'poi' AS kind,
        any_value(name) AS name,
        any_value(c.prefecture || coalesce(c.county, '') || c.city || coalesce(c.ward, '')) AS address,
        NULL AS reading,
        any_value(l.local_government_code) AS local_government_code,
        avg(l.longitude) AS longitude,
        avg(l.latitude) AS latitude,
        -- 人のいない設備 (unattended_kind) は設備の種類にする。types.json で unattended の種類は、Worker が
        -- type で名指ししたときだけ返す
        any_value(CASE
            WHEN source = 'bus' THEN 'bus_stop' WHEN source = 'lake' THEN 'lake'
            WHEN source = 'evacuation' THEN 'evacuation_site'
            WHEN unattended_kind = 'atm' THEN 'atm' WHEN unattended_kind = 'parking' THEN 'parking'
            WHEN unattended_kind = 'locker' THEN 'parcel_locker' WHEN unattended_kind = 'kiosk' THEN 'rental_kiosk'
            WHEN unattended_kind = 'photo_booth' THEN 'photo_booth'
            WHEN unattended_kind IS NOT NULL THEN 'unattended_facility'
            ELSE coalesce(basic_category, 'point_of_interest')
        END) AS primary_type,
        NULL AS lines,
        -- Wikidata の行は日本語版ウィキペディアに記事のある場所なので、Overture の施設 (確信度 0〜1) より上に並べる
        any_value(CASE source
            WHEN 'bus' THEN 1.0 WHEN 'lake' THEN 3.0 WHEN 'evacuation' THEN 1.5 WHEN 'wikidata' THEN 2.0
            ELSE coalesce(overture_confidence, 0)
        END) AS importance,
        any_value(source IN ('bus', 'lake')) AS id_from_name,
        any_value(l.wikidata_id) AS wikidata_id
    FROM {{ ref('stg_poi_landmark') }} AS l
    LEFT JOIN {{ ref('stg_address_br_city') }} AS c ON c.local_government_code = l.local_government_code
    GROUP BY 1
),

-- Wikidata の項目の画像 (P18) の 1 枚目 (推奨のランクを先に)。人が写っている印 (personality) のある画像は使わない。
-- 縮小画像 (幅 640px) の URL と、表示に要る作者・ライセンス・元のページを持つ
photo AS (
    SELECT
        i.wikidata_id,
        f.thumbnail_url AS photo_url,
        f.thumbnail_width AS photo_width,
        f.thumbnail_height AS photo_height,
        f.artist AS photo_author,
        f.license AS photo_license,
        f.license_url AS photo_license_url,
        f.source_url AS photo_source_url
    FROM {{ ref('stg_wikidata_image') }} AS i
    JOIN {{ ref('stg_commons_file') }} AS f USING (file_name)
    WHERE f.thumbnail_url IS NOT NULL AND f.license IS NOT NULL AND NOT list_contains(f.restrictions, 'personality')
    QUALIFY row_number() OVER (PARTITION BY i.wikidata_id ORDER BY i.preferred DESC, i.ordinal) = 1
),

poi AS (
    SELECT * FROM (
        SELECT p.*, photo.* EXCLUDE (wikidata_id)
        FROM (SELECT * FROM store UNION ALL BY NAME SELECT * FROM landmark) AS p
        LEFT JOIN photo USING (wikidata_id)
    )
    -- 名前が空の行は載せない。公的な一覧のある種類 (types.json の listed: 駅・学校・病院と診療所・公民館など) は、一覧に載らない行を載せない
    WHERE trim(name) <> '' AND NOT ((source_key LIKE 'overture-%' OR source_key LIKE 'poi-%')
        AND primary_type IN (SELECT type FROM read_json('reference/types.json') WHERE listed))
),

-- 市区町村のローマ字 (アドレス・ベース・レジストリ)。小さい単位から書く ("Chiyoda-ku, Tokyo")
city_roma AS (
    SELECT
        local_government_code,
        concat_ws(', ', ward_en, city_en, county_en, prefecture_en) AS area_en,
        concat_ws(', ', county_en, prefecture_en) AS above_en
    FROM {{ ref('stg_address_br_city') }}
)

-- source_key は種類と元のデータのコード (station-003766、overture-<GERS ID>)。
-- 場所の ID は UUID にする。Overture の施設は GERS ID をそのまま使い、ほかは国を付けた source_key (jp-station-003766) から
-- UUID v5 で作る。作り直しても同じ場所は同じ ID になる
SELECT
    CASE WHEN source = 'overture' THEN source_id ELSE {{ place_uuid("'jp-' || source_key") }} END AS place_id,
    'JP' AS country,
    source,
    source_id,
    * EXCLUDE (source_key, source, source_id, id_from_name, registry_unlisted),
    coalesce(id_from_name, false) AS id_from_name,
    coalesce(registry_unlisted, false) AS registry_unlisted
FROM (
    SELECT
        split_part(source_key, '-', 1) AS source,
        substr(source_key, strpos(source_key, '-') + 1) AS source_id,
        * EXCLUDE (area_en, above_en, brand_wikidata, name_qid),
        -- 所在地のローマ字。日本語の所在地と同じ範囲 (市区町村の行は都道府県と郡、ほかは都道府県から市区町村まで)。
        -- 旧市町村は当時の名前のローマ字が無いので NULL
        CASE kind
            WHEN 'city' THEN nullif(above_en, '')
            WHEN 'prefecture' THEN NULL
            WHEN 'former_city' THEN NULL
            ELSE area_en
        END AS address_en
    FROM (
        SELECT * FROM pref
        UNION ALL BY NAME SELECT * FROM city
        UNION ALL BY NAME SELECT * FROM town
        UNION ALL BY NAME SELECT * FROM former_city
        UNION ALL BY NAME SELECT * FROM station
        UNION ALL BY NAME SELECT * FROM poi
    ) AS u
    -- 日本語でない名前 (英語・中国語・韓国語) は Wikidata の項目の名前。項目の無いチェーンの店はチェーンの名前
    -- (セブン-イレブン 新宿3丁目店 → 7-Eleven)。支店名は訳せないので付けない
    LEFT JOIN (SELECT wikidata_id AS name_qid, * EXCLUDE (wikidata_id) FROM {{ ref('stg_wikidata_name') }}) AS n
        ON n.name_qid = coalesce(u.wikidata_id, u.brand_wikidata)
    LEFT JOIN city_roma USING (local_government_code)
)
ORDER BY place_id
