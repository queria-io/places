-- 候補にする場所。1 行が 1 か所で、都道府県・市区町村・旧市町村・町字 (大字・町)・駅・施設を 1 つの表に並べる。
-- importance は並べるときの重みで、使われる量の常用対数 (都道府県・市区町村・町字は人口、駅は乗降客数)。
-- 人口などの量の無いものは固定の値にする: 湖沼 3、旧市町村 2、公的な一覧の施設 1.5、バス停 1。
-- Overture の施設は確からしさ (0〜1) で、ほかのどれよりも後ろに並ぶ。
-- 公的な一覧のある種類 (駅・学校・病院と診療所・公民館・湖沼) は公的な一覧を使い、Overture の同じ種類は除く
WITH small_area AS (
    SELECT prefecture_code || city_code AS code5, area_name, jinko
    FROM {{ ref('stg_e_stat_small_area') }}
    WHERE area_name IS NOT NULL
),

city_population AS (
    SELECT code5, sum(jinko) AS population FROM small_area GROUP BY code5
),

pref AS (
    SELECT
        'pref-' || p.pref_code AS source_key,
        'prefecture' AS kind,
        p.pref_name AS name,
        NULL AS address,
        p.pref_name_kana AS reading,
        p.lg_code,
        ST_X(p.geometry) AS lng,
        ST_Y(p.geometry) AS lat,
        'administrative_area_level_1' AS primary_type,
        NULL AS lines,
        log10(1 + (SELECT sum(population) FROM city_population c WHERE left(c.code5, 2) = p.pref_code))
            AS importance,
        'https://dataset.address-br.digital.go.jp/' AS source_url
    FROM {{ ref('stg_address_br_pref') }} AS p
    WHERE p.geometry IS NOT NULL
),

-- 政令市は市の行と区の行の両方を候補にする。市の行の人口は、同じ都道府県・同じ市の名前の区の行の合計
-- (区のコードは市のコードと頭 4 桁が同じとは限らない。横浜市 14100 の区は 14101〜14118)
wards AS (
    SELECT pref_name, city_name, lg_code_5
    FROM {{ ref('stg_address_br_city') }}
    WHERE ward_name IS NOT NULL
),

city AS (
    SELECT
        'city-' || c.lg_code AS source_key,
        'city' AS kind,
        c.city_name || coalesce(c.ward_name, '') AS name,
        c.pref_name || coalesce(c.county_name, '') AS address,
        c.city_name_kana || coalesce(c.ward_name_kana, '') AS reading,
        c.lg_code,
        ST_X(c.geometry) AS lng,
        ST_Y(c.geometry) AS lat,
        'locality' AS primary_type,
        NULL AS lines,
        log10(1 + coalesce(
            (SELECT population FROM city_population p WHERE p.code5 = c.lg_code_5),
            (SELECT sum(w.population) FROM city_population w
             INNER JOIN wards AS d ON d.lg_code_5 = w.code5
             WHERE d.pref_name = c.pref_name AND d.city_name = c.city_name AND c.ward_name IS NULL),
            0
        )) AS importance,
        'https://dataset.address-br.digital.go.jp/' AS source_url
    FROM {{ ref('stg_address_br_city') }} AS c
    WHERE c.geometry IS NOT NULL
),

-- 町字は大字・町の単位にまとめる。丁目・小字の代表点を平均して 1 点にする
oaza AS (
    SELECT
        lg_code,
        left(machiaza_id, 4) AS oaza_id,
        any_value(pref_name || coalesce(county_name, '') || city_name || coalesce(ward_name, '')) AS address,
        any_value(oaza_cho) AS name,
        any_value(oaza_cho_kana) AS reading,
        avg(ST_X(geometry)) AS lng,
        avg(ST_Y(geometry)) AS lat
    FROM {{ ref('stg_address_br_town') }}
    WHERE oaza_cho IS NOT NULL AND geometry IS NOT NULL AND status_flg <> '3'
    GROUP BY lg_code, left(machiaza_id, 4)
),

-- 町字の人口は、国勢調査の小地域のうち名前が大字と同じか「大字 + 丁目」のものの合計
town_population AS (
    SELECT o.lg_code, o.oaza_id, sum(s.jinko) AS population
    FROM oaza AS o
    INNER JOIN small_area AS s
        ON s.code5 = left(o.lg_code, 5)
        AND (
            s.area_name = regexp_replace(o.name, '^大?字', '')
            OR regexp_full_match(s.area_name, regexp_replace(o.name, '^大?字', '') || '[０-９0-9一二三四五六七八九十]+丁目')
        )
    GROUP BY o.lg_code, o.oaza_id
),

town AS (
    SELECT
        'town-' || o.lg_code || '-' || o.oaza_id AS source_key,
        'town' AS kind,
        o.name,
        o.address,
        o.reading,
        o.lg_code,
        o.lng,
        o.lat,
        'sublocality' AS primary_type,
        NULL AS lines,
        log10(1 + coalesce(p.population, 0)) AS importance,
        'https://dataset.address-br.digital.go.jp/' AS source_url
    FROM oaza AS o
    LEFT JOIN town_population AS p USING (lg_code, oaza_id)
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

station AS (
    SELECT
        'station-' || g.station_group_code AS source_key,
        'station' AS kind,
        -- 路面電車には「広島駅」のように「駅」まで名前のうちの停留場がある。重ねて「駅駅」にしない
        CASE WHEN g.name LIKE '%駅' THEN g.name ELSE g.name || '駅' END AS name,
        m.prefecture_name || coalesce(m.county_name, '') || m.city_name || coalesce(m.ward_name, '') AS address,
        NULL AS reading,
        -- 国土数値情報の行政区域は 5 桁。検査数字を付けて 6 桁にする
        {{ local_government_code('m.lg_code') }} AS lg_code,
        g.lng,
        g.lat,
        'train_station' AS primary_type,
        g.lines,
        log10(1 + g.passengers) AS importance,
        'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2024.html' AS source_url
    FROM station_group AS g
    LEFT JOIN {{ ref('stg_nlftp_municipality') }} AS m ON ST_Contains(m.geometry, ST_Point(g.lng, g.lat))
    QUALIFY row_number() OVER (PARTITION BY g.station_group_code ORDER BY m.lg_code) = 1
),

-- 合併などで無くなった市区町村。所在地には当時の都道府県と郡に、今の市区町村を添える
former_city AS (
    SELECT
        'former-' || f.geoshape_city_id AS source_key,
        'former_city' AS kind,
        f.name || f.suffix AS name,
        -- 政令市は区まで書くと一部の区だけを指すので、市までにする
        f.prefecture || coalesce(f.county_or_city, '') || coalesce('（現 ' || c.city_name || '）', '') AS address,
        NULL AS reading,
        f.current_lg_code AS lg_code,
        f.lng,
        f.lat,
        'former_locality' AS primary_type,
        NULL AS lines,
        2.0 AS importance,
        'https://geoshape.ex.nii.ac.jp/city/' AS source_url
    FROM {{ ref('stg_codh_municipality') }} AS f
    LEFT JOIN {{ ref('stg_address_br_city') }} AS c ON c.lg_code = f.current_lg_code
    WHERE NOT f.is_current AND f.lng IS NOT NULL
    QUALIFY row_number() OVER (PARTITION BY f.geoshape_city_id ORDER BY f.valid_to DESC) = 1
),

-- 公的な一覧の施設。所在地は点の入る市区町村にする (一覧ごとに住所の書き方が違うため)。
-- ID は一覧のコード (学校コード、避難場所の共通 ID、医療情報ネットの ID、介護保険・障害福祉サービスの事業所番号) から作る。
-- コードの無い一覧は、市区町村コードと、名前と一覧の住所 (公共施設・福祉施設) から作る。
-- 座標は年ごとに動くので ID に入れない。同じ市区町村の同じ名前で、一覧の住所の無いもの (上りと下りのバス停、
-- 1 つの湖の複数の面) は 1 件にまとめ、座標はその平均にする
listed AS (
    SELECT 'bus' AS source, NULL AS code, stop_name AS name, NULL AS listed_address, 'bus_stop' AS primary_type,
        1.0 AS importance, geometry, 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P11-v3_0.html' AS source_url
    FROM {{ ref('stg_nlftp_bus_stop') }}
    UNION ALL
    SELECT 'school', school_code, school_name, NULL,
        CASE WHEN school_class LIKE '%大学%' THEN 'university' ELSE 'school' END, 1.5, geometry,
        'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P29-2021.html'
    FROM {{ ref('stg_nlftp_school') }}
    UNION ALL
    -- 病院・診療所・歯科診療所 (医療情報ネット)。助産所と薬局は載せない
    SELECT 'medical', id, name, NULL,
        CASE facility_type WHEN '病院' THEN 'hospital' WHEN '歯科診療所' THEN 'dentist' ELSE 'doctor' END,
        1.5, geometry, 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryou/newpage_43373.html'
    FROM {{ ref('stg_mhlw_iryo_joho_net_facility') }}
    WHERE facility_type IN ('病院', '診療所', '歯科診療所')
    UNION ALL
    -- 医療情報ネットに載っていない医療機関を国土数値情報で補う。両方に載る医療機関は place_same が
    -- 医療情報ネットの方を残す (ID がコードから作られる方を残すため)
    SELECT 'medical_nlftp', NULL, institution_name, address,
        CASE medical_class WHEN '病院' THEN 'hospital' WHEN '歯科診療所' THEN 'dentist' ELSE 'doctor' END,
        1.5, geometry, 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P04-v3_0.html'
    FROM {{ ref('stg_nlftp_medical_institution') }}
    UNION ALL
    SELECT 'public', NULL, facility_name, address,
        CASE WHEN facility_class LIKE '%公民館%' OR facility_class LIKE '%集会%' THEN 'community_center'
            ELSE 'city_hall' END,
        1.5, geometry, 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P05-2022.html'
    FROM {{ ref('stg_nlftp_public_facility') }}
    UNION ALL
    -- 介護サービス事業所。1 行は事業所 × サービス種類なので、事業所番号ごとに 1 件にする。
    -- 名前はサービス種類の名前の順で最初の行のもの
    SELECT 'care', establishment_number, arg_min(name, service_type), NULL, 'welfare_facility', 1.5,
        arg_min(geometry, service_type), 'https://www.mhlw.go.jp/stf/kaigo-kouhyou_opendata.html'
    FROM {{ ref('stg_mhlw_kaigo_establishment') }}
    WHERE establishment_number IS NOT NULL AND geometry IS NOT NULL
    GROUP BY establishment_number
    UNION ALL
    -- 障害福祉サービス等事業所。介護と同じく事業所番号ごとに 1 件にする
    SELECT 'disability', establishment_number, arg_min(name, service_type), NULL, 'welfare_facility', 1.5,
        arg_min(geometry, service_type), 'https://www.wam.go.jp/content/wamnet/pcpub/top/sfkopendata/'
    FROM {{ ref('stg_mhlw_shougai_establishment') }}
    WHERE geometry IS NOT NULL
    GROUP BY establishment_number
    UNION ALL
    -- 国土数値情報の福祉施設のうち、介護サービス・障害福祉サービスの事業所の一覧に載る種類を除いたもの
    -- (保育所、児童館、有料老人ホーム、老人福祉センター、地域包括支援センターなど)
    SELECT 'welfare', NULL, institution_name, address, 'welfare_facility', 1.5, geometry,
        'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P14-v2_1.html'
    FROM {{ ref('stg_nlftp_welfare') }}
    WHERE middle_class NOT IN (
        '介護保険等の施設', '老人デイサービスセンター', '老人短期入所施設',
        '障害者サービス施設', '障害者支援施設', '児童発達支援センター', '障害児入所施設'
    )
    UNION ALL
    SELECT 'evacuation', site_id, site_name, NULL, 'evacuation_site', 1.5, geometry,
        'https://www.gsi.go.jp/bousaichiri/hinanbasho.html'
    FROM {{ ref('stg_gsi_emergency_evacuation_site') }}
    UNION ALL
    SELECT 'lake', NULL, lake_name, NULL, 'natural_feature', 3.0, ST_PointOnSurface(geometry),
        'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-W09-2005.html'
    FROM {{ ref('stg_nlftp_lake') }}
),

located AS (
    SELECT
        l.*,
        coalesce(m.lg_code, '00000') AS lg_code,
        m.prefecture_name || coalesce(m.county_name, '') || m.city_name || coalesce(m.ward_name, '') AS address
    FROM listed AS l
    LEFT JOIN {{ ref('stg_nlftp_municipality') }} AS m ON ST_Contains(m.geometry, l.geometry)
    WHERE l.name IS NOT NULL AND l.name <> '' AND l.geometry IS NOT NULL
    QUALIFY row_number() OVER (PARTITION BY l.source, l.code, l.name, l.listed_address, l.geometry ORDER BY m.lg_code) = 1
),

facility AS (
    SELECT
        source || '-' || coalesce(code, lg_code || '-' || left(md5(name || coalesce('|' || listed_address, '')), 12)) AS source_key,
        'poi' AS kind,
        any_value(name) AS name,
        any_value(address) AS address,
        NULL AS reading,
        -- ID の元 (source_key) は 5 桁のコードで作る (変えない)。列は検査数字を付けた 6 桁
        {{ local_government_code("nullif(any_value(lg_code), '00000')") }} AS lg_code,
        avg(ST_X(geometry)) AS lng,
        avg(ST_Y(geometry)) AS lat,
        any_value(primary_type) AS primary_type,
        NULL AS lines,
        any_value(importance) AS importance,
        any_value(source_url) AS source_url,
        -- 元のデータにコードが無く、ID を名前から作った場所。名前が変わると ID も変わる
        code IS NULL AS id_from_name
    FROM located
    GROUP BY ALL
),

poi AS (
    SELECT
        'overture-' || p.id AS source_key,
        'poi' AS kind,
        coalesce(p.name_ja, p.name) AS name,
        c.pref_name || coalesce(c.county_name, '') || c.city_name || coalesce(c.ward_name, '') AS address,
        NULL AS reading,
        p.local_government_code AS lg_code,
        p.longitude AS lng,
        p.latitude AS lat,
        coalesce(p.basic_category, 'point_of_interest') AS primary_type,
        NULL AS lines,
        p.confidence AS importance,
        'https://docs.overturemaps.org/guides/places/' AS source_url
    FROM {{ ref('stg_overturemaps_place') }} AS p
    LEFT JOIN {{ ref('stg_address_br_city') }} AS c ON c.lg_code = p.local_government_code
    WHERE p.exclude_reason IS NULL
        AND coalesce(p.name_ja, p.name) <> ''
        -- 公的な一覧のある種類 (駅・学校・病院と診療所・公民館・湖沼)
        AND coalesce(p.basic_category, '') NOT IN (
            'train_station', 'elementary_school', 'middle_school', 'high_school', 'college_university',
            'preschool', 'kindergarten', 'hospital', 'dental_clinic', 'primary_care_or_general_clinic',
            'pediatric_clinic', 'community_center', 'lake'
        )
)

-- source_key は種類と元のデータのコード (station-003766、overture-<GERS ID>)。
-- 場所の ID は UUID にする。Overture の施設は GERS ID をそのまま使い、ほかは国を付けた source_key (jp-station-003766) から
-- UUID v5 で作る。作り直しても同じ場所は同じ ID になる
SELECT
    CASE WHEN source = 'overture' THEN source_id ELSE {{ place_uuid("'jp-' || source_key") }} END AS place_id,
    'JP' AS country,
    source,
    source_id,
    * EXCLUDE (source_key, source, source_id, id_from_name),
    coalesce(id_from_name, false) AS id_from_name
FROM (
    SELECT
        split_part(source_key, '-', 1) AS source,
        substr(source_key, strpos(source_key, '-') + 1) AS source_id,
        *
    FROM (
        SELECT * FROM pref
        UNION ALL BY NAME SELECT * FROM city
        UNION ALL BY NAME SELECT * FROM town
        UNION ALL BY NAME SELECT * FROM former_city
        UNION ALL BY NAME SELECT * FROM station
        UNION ALL BY NAME SELECT * FROM facility
        UNION ALL BY NAME SELECT * FROM poi
    )
)
ORDER BY place_id
