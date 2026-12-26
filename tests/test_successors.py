import duckdb

from places.successors import successors_sql


def table(columns: str, *rows: tuple) -> str:
    if not rows:
        return f"(SELECT * FROM (VALUES ({', '.join('NULL::VARCHAR' for _ in columns.split(', '))})) AS t ({columns}) WHERE false)"
    return f"(SELECT * FROM (VALUES {', '.join(map(sql_row, rows))}) AS t ({columns}))"


def sql_row(row: tuple) -> str:
    return f"({', '.join('NULL::VARCHAR' if v is None else repr(v) for v in row)})"


def successors(previous=(), recorded=(), places=(), source_ids=(), poi_successors=()):
    rows = duckdb.sql(
        successors_sql(
            previous=table("place_id, source, source_id, poi_id", *previous),
            recorded=f"(SELECT * REPLACE (changed_at::TIMESTAMPTZ AS changed_at) FROM {table('previous_place_id, place_id, changed_at', *recorded)})",
            places=table("place_id, poi_id", *places),
            source_ids=table("poi_id, source, source_id", *source_ids),
            poi_successors=table("previous_poi_id, poi_id", *poi_successors),
        )
    ).fetchall()
    return {previous_id: (place_id, changed_at.year) for previous_id, place_id, changed_at in rows}


def ids(result):
    return {previous_id: place_id for previous_id, (place_id, _) in result.items()}


def test_same_store_under_a_new_place_id():
    # 同じ poi_id の店に公的な一覧のコードが付き、場所の ID が変わった
    assert ids(successors(previous=[("old", "overture", "old", "s1")], places=[("new", "s1")])) == {"old": "new"}


def test_store_whose_poi_id_changed():
    assert ids(
        successors(previous=[("old", "poi", "s1", "s1")], places=[("new", "s2")], poi_successors=[("s1", "s2")])
    ) == {"old": "new"}


def test_landmark_found_by_its_source_id():
    assert ids(
        successors(
            previous=[("old", "overture", "old", None), ("bus", "bus", "x", None)],
            places=[("new", "s1")],
            source_ids=[("s1", "overture", "old"), ("s1", "bus", "x")],
        )
    ) == {"old": "new"}


def test_ambiguous_and_unknown_ids_are_left_out():
    assert successors(
        previous=[("split", "poi", "s1", "s1"), ("closed", "poi", "s9", "s9")],
        places=[("a", "s2"), ("b", "s3")],
        poi_successors=[("s1", "s2"), ("s1", "s3")],
    ) == {}


def test_recorded_rows_follow_the_current_place():
    recorded = [(name, target, "2020-01-01") for name, target in [("a", "stays"), ("b", "moved"), ("c", "gone"), ("back", "stays")]]
    result = successors(
        previous=[("moved", "poi", "s1", "s1"), ("gone", "poi", "s9", "s9")],
        recorded=recorded,
        places=[("stays", "s0"), ("new", "s1"), ("back", "s5")],
    )
    assert ids(result) == {"a": "stays", "b": "new", "moved": "new"}
    assert result["b"][1] == 2020
    assert result["moved"][1] > 2020
