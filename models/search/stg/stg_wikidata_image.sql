-- wikidata.items.statements の画像 (P18)。値は Wikimedia Commons のファイル名 (「File:」を除いたもの)
SELECT id AS wikidata_id, value AS file_name, rank = 'preferred' AS preferred, ordinal
FROM wikidata.items.statements
WHERE property = 'P18' AND snak_type = 'value' AND rank <> 'deprecated'
