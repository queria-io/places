-- mhlw.iryo_joho_net.facility を読む。Queria の公開データセットの表をこのデータセットの raw とみなす。
-- 行の出典 (source_url) は、その行を読んだファイル (source_file) の掲載ページ。無ければファイルの URL
SELECT t.*, coalesce(f.page_url, f.url) AS source_url
FROM mhlw.iryo_joho_net.facility AS t
LEFT JOIN mhlw.iryo_joho_net.source_file AS f ON f.sha256 = t.source_sha256
