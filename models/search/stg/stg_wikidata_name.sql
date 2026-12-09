-- wikidata.items.labels の日本語でない名前。項目ごとに 1 行。中国語は簡体字・繁体字の名前が無ければ zh の名前を使う
SELECT
    id AS wikidata_id,
    max(text) FILTER (WHERE language = 'en') AS name_en,
    coalesce(max(text) FILTER (WHERE language = 'zh-hans'), max(text) FILTER (WHERE language = 'zh')) AS name_zh_hans,
    coalesce(max(text) FILTER (WHERE language = 'zh-hant'), max(text) FILTER (WHERE language = 'zh')) AS name_zh_hant,
    max(text) FILTER (WHERE language = 'ko') AS name_ko
FROM wikidata.items.labels
WHERE kind = 'label' AND language IN ('en', 'zh-hans', 'zh-hant', 'zh', 'ko')
GROUP BY id
