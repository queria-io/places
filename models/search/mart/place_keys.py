"""Search keys of the places. One row is one key of one place, sorted by key.

The Worker reads the rows whose key starts with the folded input (places/fold.py and
worker/src/fold.ts). Each place gets keys for its name, for the usual short forms of the name
(新宿区 → 新宿, 大字三沢 → 三沢, 新宿駅 → 新宿), and for the readings of those. Readings come from the
address base registry for prefectures, cities and towns, and from Sudachi for the others
(stations and facilities). Former municipalities get no keys: search finds the places that exist now. Each place also gets keys from each later word of its name
(split by Sudachi), so that a word in the middle of a name finds it. Names in English, Chinese and Korean
(from Wikidata) are keys too. Places that
another source already holds (same_places) get no keys. A store of a chain also gets keys for the
chain's name and its other names (スタバ, マック) from reference/brand_alias.csv. Each row also carries what an autocomplete answer shows, so one read answers a query.
"""

import re

import pyarrow as pa
from sudachipy import Dictionary, SplitMode

from places.brand import brand_aliases
from places.fold import fold

# Names in other languages (from Wikidata). Each is a whole key of its own, and an answer can show it
OTHER_NAMES = ["name_en", "name_zh_hans", "name_zh_hant", "name_ko"]
COLUMNS = [
    "place_id", "source", "kind", "name", *OTHER_NAMES, "address", "address_en", "reading", "longitude", "latitude", "primary_type", "importance",
    "registry_unlisted",
]

_PREF_SUFFIX = re.compile(r"(都|府|県)$")
_PREF_READING_SUFFIX = re.compile(r"(ト|フ|ケン)$")
_CITY_SUFFIX = re.compile(r"(市|区|町|村)$")
_CITY_READING_SUFFIX = re.compile(r"(シ|ク|チョウ|マチ|ソン|ムラ)$")
_AZA = re.compile(r"^大?字")
_STATION = re.compile(r"駅$")
_WORDS = re.compile(r"[\s　]+")
# Keys are cut to this many characters. DuckDB leaves out the min/max of a row group when a string in
# it is longer than 256 bytes, and the Worker could then no longer skip that row group.
# Keep in sync with KEY_LENGTH in worker/src/search.ts
KEY_LENGTH = 60
# The table is written as this many files, split by the first character of the key (key_bucket). A prefix
# search reads one file, so the Worker opens only that file's footer.
# Keep in sync with KEY_BUCKETS in worker/src/search.ts
KEY_BUCKETS = 64


def key_bucket(key: str) -> int:
    return ord(key[0]) % KEY_BUCKETS


def _reader():
    tokenizer = Dictionary(dict="full").create()

    def read(text: str) -> str:
        return "".join(
            m.reading_form() for m in tokenizer.tokenize(text) if m.part_of_speech()[0] != "補助記号"
        )

    return read


def _splitter():
    tokenizer = Dictionary(dict="full").create(SplitMode.B)

    def later_words(text: str) -> list[str]:
        words = [m for m in tokenizer.tokenize(text) if m.part_of_speech()[0] not in ("補助記号", "空白")]
        return [text[m.begin():] for m in words[1:]]

    return later_words


def _later_words_by_space(text: str) -> list[str]:
    words = _WORDS.split(text.strip())
    return [" ".join(words[i:]) for i in range(1, len(words))]


def _short_forms(kind: str, name: str, reading: str | None) -> list[tuple[str, str | None]]:
    """The name and its short forms, each with its reading when known."""
    if kind == "prefecture" and name != "北海道":
        return [(name, reading), (_PREF_SUFFIX.sub("", name), reading and _PREF_READING_SUFFIX.sub("", reading))]
    if kind == "city":
        short = _CITY_SUFFIX.sub("", name)
        return [(name, reading)] + (
            [(short, reading and _CITY_READING_SUFFIX.sub("", reading))] if len(short) >= 2 else []
        )
    if kind == "town":
        return [(name, reading), (_AZA.sub("", name), reading)]
    if kind == "station":
        return [(name, reading), (_STATION.sub("", name), reading)]
    return [(name, reading)]


def has_keys(kind: str) -> bool:
    """Search finds the places that exist now, so former municipalities get no keys (/v1/places still reads them)."""
    return kind != "former_city"


def keys_of(
    kind: str,
    name: str,
    reading: str | None,
    read,
    later_words=_later_words_by_space,
    brand: str | None = None,
    aliases: dict[str, list[str]] | None = None,
    other_names: list[str | None] | None = None,
) -> list[tuple[str, bool]]:
    """Keys of one place. whole is false for a key that starts at a later word of the name. The chain's name
    and other names are whole: a store answers スタバ as fully as one named スタバ does."""
    forms = _short_forms(kind, name, reading)
    if reading is None:
        # Without a reading from the registry, read the shortest form (新宿駅 → 新宿 → シンジュク)
        forms = [(text, read(text)) for text, _ in forms[-1:]] + forms[:-1]
    keys = {}
    for text, yomi in forms:
        for k in (fold(text)[:KEY_LENGTH], fold(yomi)[:KEY_LENGTH] if yomi else ""):
            if k:
                keys[k] = True
    # The name from a later word on (スターバックス 新宿南口店 → 新宿南口店, 東京大学医学部附属病院 → 附属病院),
    # so that a word in the middle of a name also finds it
    for rest in later_words(name):
        k = fold(rest)[:KEY_LENGTH]
        if len(k) >= 2:
            keys.setdefault(k, False)
    # The chain's name, its reading and its other names (CoCo壱番屋 → ココイチバンヤ, ココイチ). Only when the name
    # has the chain's name or one of its other names in it (ドコモショップ for NTTドコモ, ENEOS for エネオス): a store
    # matched to the wrong chain does not turn up under that chain. Aliases are looked up by the folded brand
    texts = [brand, *(aliases or {}).get(fold(brand), [])] if brand else []
    folded_name = fold(name)
    if any(fold(t) and fold(t) in folded_name for t in texts):
        for text in texts:
            for k in (fold(text)[:KEY_LENGTH], fold(read(text))[:KEY_LENGTH]):
                if len(k) >= 2:
                    keys[k] = True
    # Names in other languages (Tokyo Tower, 东京塔, 도쿄 타워) and their later words (Kokugikan)
    for other in filter(None, other_names or []):
        k = fold(other)[:KEY_LENGTH]
        if k:
            keys[k] = True
        for rest in _later_words_by_space(other):
            k = fold(rest)[:KEY_LENGTH]
            if len(k) >= 2:
                keys.setdefault(k, False)
    return list(keys.items())


def model(dbt, session):
    dbt.config(materialized="table")
    place = dbt.ref("places")
    # Python holds only what the keys are made from. The rest of each row is joined and sorted in DuckDB,
    # which can spill to disk: the keys repeat each place's row several times
    made_from = ("place_id", "kind", "name", "reading", "brand", *OTHER_NAMES)
    places = place.project(", ".join(made_from)).to_arrow_table()
    # Leave out the places another source already holds (same_places)
    left_out = dbt.ref("same_places")
    same = set(left_out.project("place_id").to_arrow_table()["place_id"].to_pylist())
    read, later_words, aliases = _reader(), _splitter(), brand_aliases()
    ids, keys, wholes = [], [], []
    for place_id, kind, name, reading, brand, *others in zip(*(places[c].to_pylist() for c in made_from)):
        if place_id in same or not has_keys(kind):
            continue
        for key, whole in keys_of(kind, name, reading, read, later_words, brand, aliases, others):
            ids.append(place_id)
            keys.append(key)
            wholes.append(whole)
    del places, same
    keyed = session.from_arrow(
        pa.table(
            {
                "key_place_id": pa.array(ids, pa.string()),
                "key": pa.array(keys, pa.string()),
                "whole": pa.array(wholes, pa.bool_()),
                "key_bucket": pa.array([key_bucket(k) for k in keys], pa.int8()),
            }
        )
    )
    del ids, keys, wholes
    # One file's rows in a row: DuckDB keeps the order within a file only when the files are not interleaved
    return (
        keyed.join(place.project(", ".join(COLUMNS)), "key_place_id = place_id::VARCHAR")
        .project(", ".join(["key", "whole", *COLUMNS, "key_bucket"]))
        .order("key_bucket, key, importance DESC, place_id")
    )
