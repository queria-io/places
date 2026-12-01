-- overturemaps.places.place を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 行の出典 (source_url) は、その行を読んだファイル (source_file) の掲載ページ。無ければファイルの URL
SELECT t.* EXCLUDE (source_url), coalesce(f.page_url, f.url) AS source_url
FROM overturemaps.places.place AS t
LEFT JOIN overturemaps.places.source_file AS f ON f.url = t.source_url
