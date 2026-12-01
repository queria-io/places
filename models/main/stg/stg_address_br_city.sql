-- address_br.main.mart_city を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 行の出典 (source_url) は、その行を読んだファイル (source_file) の掲載ページ。無ければファイルの URL
SELECT t.*, coalesce(f.page_url, f.url) AS source_url
FROM address_br.main.mart_city AS t
LEFT JOIN address_br.main.source_file AS f ON f.sha256 = t.source_sha256
