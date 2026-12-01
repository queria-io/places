{#
  場所の ID。name (jp-station-003766 のような国・種類・元のコード) から UUID v5 (RFC 9562) を作る。
  同じ name からは毎回同じ ID になる。名前空間は uuid5(NAMESPACE_URL, 'https://places-search.queria.io/')。
  places_search/place_id.py と worker/src/place-id.ts も同じ規則で作り、cases/place_id.json で試験する
#}
{% macro place_uuid(name) -%}
list_transform([sha1(from_hex('2793c141cbcf55659130086d989b3960') || encode({{ name }}))], lambda h:
    substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-5' || substr(h, 14, 3) || '-'
    || substr('89ab89ab89ab89ab', instr('0123456789abcdef', substr(h, 17, 1)), 1) || substr(h, 18, 3) || '-'
    || substr(h, 21, 12))[1]
{%- endmacro %}
